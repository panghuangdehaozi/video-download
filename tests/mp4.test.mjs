import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { runInNewContext } from 'node:vm'

const source = readFileSync(new URL('../extension/mp4.js', import.meta.url), 'utf8')
const mux = runInNewContext(source + '\nmuxMp4', { Blob })

function encode(input, flags) {
  const mp4 = execFileSync('ffmpeg', [
    '-v', 'error', '-f', 'lavfi', '-i', input, ...flags, '-f', 'mp4', 'pipe:1'
  ])
  return new Blob([mp4])
}

test('交错合并时间基准不同且原始轨道 ID 相同的两条流，输出可完整解码', async () => {
  const video = encode('testsrc2=duration=3:size=240x136:rate=25', [
    '-c:v', 'libx264', '-g', '25', '-movflags', 'empty_moov+default_base_moof+frag_keyframe+dash'
  ])
  const audio = encode('sine=frequency=660:duration=3:sample_rate=44100', [
    '-c:a', 'aac', '-movflags', 'empty_moov+frag_keyframe', '-frag_duration', '500000'
  ])
  const file = await mux(video, audio, 3, new AbortController().signal)
  const input = Buffer.from(await file.arrayBuffer())
  const { streams } = JSON.parse(execFileSync('ffprobe', [
    '-v', 'error', '-show_entries', 'stream=codec_name,id,nb_read_frames',
    '-count_frames', '-of', 'json', 'pipe:0'
  ], { input }))
  assert.deepEqual(streams.map(s => s.codec_name), ['h264', 'aac'])
  assert.notEqual(streams[0].id, streams[1].id)
  assert.equal(Number(streams[0].nb_read_frames), 75)
  assert.ok(Number(streams[1].nb_read_frames) > 125)
  execFileSync('ffmpeg', ['-v', 'error', '-xerror', '-i', 'pipe:0', '-f', 'null', '-'], { input })
})

test('异常分片明确失败，取消操作中止合并', async () => {
  const broken = new Blob([new Uint8Array([0, 0, 1, 0, 109, 111, 111, 102])])
  await assert.rejects(mux(broken, broken, 3, new AbortController().signal), /分片不完整/)
  await assert.rejects(mux(broken, broken, 3, AbortSignal.abort()), { name: 'AbortError' })
})
