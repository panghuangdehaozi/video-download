// B 站 DASH 的每条轨道是独立的 fragmented MP4。仅重写容器元数据，
// mdat 保留为原始 Blob 切片，避免把整部视频复制到 JS 堆中。
async function muxMp4(video, audio, duration, signal) {
  function type(view, offset = 0) {
    return String.fromCharCode(...new Uint8Array(view.buffer, view.byteOffset + offset + 4, 4))
  }

  function child(parent, name) {
    for (let pos = 8; pos < parent.byteLength;) {
      const size = parent.getUint32(pos)
      if (size < 8 || pos + size > parent.byteLength) throw new Error('MP4 容器长度无效')
      if (type(parent, pos) === name) return new DataView(parent.buffer, parent.byteOffset + pos, size)
      pos += size
    }
    throw new Error('MP4 缺少 ' + name)
  }

  function box(name, ...parts) {
    const content = new Blob(parts)
    const header = new DataView(new ArrayBuffer(4))
    header.setUint32(0, content.size + 8)
    return new Blob([header, name, content])
  }

  // mvhd、tkhd、mdhd 中的创建与修改时间在 version 1 里各多占 4 字节。
  function fieldOffset(header) {
    return header.getUint8(8) === 1 ? 28 : 20
  }

  async function readTrack(file, id, handler) {
    let ftyp, movie, track, defaults, timescale
    const fragments = []
    for (let pos = 0; pos < file.size;) {
      signal.throwIfAborted()
      const header = new DataView(await file.slice(pos, pos + 8).arrayBuffer())
      const size = header.getUint32(0)
      if (size < 8 || pos + size > file.size) throw new Error('MP4 分片不完整')
      const chunk = file.slice(pos, pos + size)
      switch (type(header)) {
        case 'ftyp':
          ftyp = chunk
          break
        case 'moov': {
          const moov = new DataView(await chunk.arrayBuffer())
          movie = child(moov, 'mvhd')
          track = child(moov, 'trak')
          const tkhd = child(track, 'tkhd')
          tkhd.setUint32(fieldOffset(tkhd), id)
          defaults = child(child(moov, 'mvex'), 'trex')
          defaults.setUint32(12, id)
          const media = child(track, 'mdia')
          const mdhd = child(media, 'mdhd')
          timescale = mdhd.getUint32(fieldOffset(mdhd))
          if (!timescale || type(child(media, 'hdlr'), 12) !== handler) {
            throw new Error('MP4 轨道类型或时间基准无效')
          }
          const stsd = child(child(child(media, 'minf'), 'stbl'), 'stsd')
          if (['encv', 'enca'].includes(type(stsd, 16))) throw new Error('不支持加密轨道')
          break
        }
        case 'moof': {
          const moof = new DataView(await chunk.arrayBuffer())
          const traf = child(moof, 'traf')
          const tfhd = child(traf, 'tfhd')
          tfhd.setUint32(12, id)
          const tfdt = child(traf, 'tfdt')
          const time = tfdt.getUint8(8) === 1 ? Number(tfdt.getBigUint64(12)) : tfdt.getUint32(12)
          fragments.push({ moof, tfhd, pos, time: time / timescale })
          break
        }
        case 'mdat': {
          const fragment = fragments.at(-1)
          if (!fragment || fragment.pos + fragment.moof.byteLength !== pos) {
            throw new Error('不支持该 MP4 分片布局')
          }
          fragment.data = chunk
          break
        }
      }
      pos += size
    }
    if (!ftyp || !movie || !fragments.length || fragments.some(f => !f.data)) {
      throw new Error('MP4 轨道不完整')
    }
    return { ftyp, movie, track, defaults, fragments }
  }

  const [v, a] = await Promise.all([readTrack(video, 1, 'vide'), readTrack(audio, 2, 'soun')])
  const movie = v.movie
  const offset = fieldOffset(movie)
  const ticks = Math.round(duration * movie.getUint32(offset))
  if (offset === 28) movie.setBigUint64(offset + 4, BigInt(ticks))
  else movie.setUint32(offset + 4, ticks)
  movie.setUint32(movie.byteLength - 4, 3)
  const moov = box('moov', movie, v.track, a.track, box('mvex', v.defaults, a.defaults))

  // 各流的 tfdt 单位不同，按秒交错排列，并重新编号。原 sidx 中的偏移已失效。
  const parts = [v.ftyp, moov]
  let position = v.ftyp.size + moov.size
  const fragments = [...v.fragments, ...a.fragments].sort((x, y) => x.time - y.time)
  for (const [index, { moof, tfhd, pos, data }] of fragments.entries()) {
    child(moof, 'mfhd').setUint32(12, index + 1)
    if (tfhd.getUint32(8) & 1) {
      tfhd.setBigUint64(16, tfhd.getBigUint64(16) + BigInt(position - pos))
    }
    parts.push(moof, data)
    position += moof.byteLength + data.size
  }
  return new Blob(parts, { type: 'video/mp4' })
}
