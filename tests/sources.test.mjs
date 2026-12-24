import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runInNewContext } from 'node:vm'
import { readBilibili, readDouyin } from '../extension/sources.js'

// 与 scripting.executeScript 一样，检测函数独立运行，不共享模块作用域。
function bili(page, play) {
  return runInNewContext('(' + readBilibili + ')()', {
    location: new URL('https://www.bilibili.com/video/BV123/?p=' + page),
    URL, URLSearchParams, AbortSignal,
    fetch(url) {
      const data = url.pathname.endsWith('/view')
        ? {
            bvid: 'BV123', title: '测试', pic: 'http://i0.hdslb.com/thumb.png',
            pages: [{ page: 1, cid: 10, part: '甲' }, { page: 2, cid: 20, part: '乙' }]
          }
        : play(url.searchParams)
      return Response.json({ code: 0, data })
    }
  })
}

test('B 站按 URL 选择分 P，同档优先 H.264，选取最高码率 AAC', async () => {
  const cdn = 'https://test.bilivideo.com/'
  const result = await bili(2, params => {
    assert.equal(params.get('cid'), '20')
    return {
      timelength: 5000, accept_quality: [80, 32], accept_description: ['1080P', '480P'],
      dash: {
        video: [
          { id: 32, codecid: 7, baseUrl: cdn + 'low', bandwidth: 200 },
          { id: 80, codecid: 12, baseUrl: cdn + 'hevc', bandwidth: 300 },
          { id: 80, codecid: 7, base_url: cdn + 'avc', bandwidth: 400 }
        ],
        audio: [
          { codecs: 'mp4a.40.2', baseUrl: cdn + 'a1', bandwidth: 64 },
          { codecs: 'mp4a.40.2', baseUrl: cdn + 'a2', bandwidth: 128 }
        ]
      }
    }
  })
  assert.equal(result.title, '测试 - P2 乙')
  assert.equal(result.choices.length, 2)
  assert.equal(result.choices[0].video[0], cdn + 'avc')
  assert.equal(result.choices[0].audio[0], cdn + 'a2')
})

test('缺失的分 P 和受保护的视频明确报错', async () => {
  assert.match((await bili(3)).error, /第 3 分 P/)
  assert.match((await bili(1, () => ({ is_drm: true }))).error, /受保护/)
})

function douyin(players, path = '/?modal_id=77') {
  return runInNewContext('(' + readDouyin + ')()', {
    location: new URL(path, 'https://www.douyin.com'),
    document: { title: '详情 - 抖音', querySelectorAll: () => players },
    innerWidth: 1280, innerHeight: 720, URL,
    getComputedStyle: () => ({ visibility: 'visible' })
  })
}

function player(src, width) {
  return {
    currentSrc: src, videoWidth: width, videoHeight: 600, paused: false,
    getBoundingClientRect: () => ({ left: 0, top: 0, right: width, bottom: 600 }),
    querySelectorAll: () => []
  }
}

test('抖音弹层优先于背景播放器，blob 播放器从当前作品读取清晰度', () => {
  const current = player('blob:https://www.douyin.com/example', 400)
  const rate = width => ({
    width, height: 720, videoFormat: 'mp4',
    playAddr: [{ src: 'https://v1.douyinvod.com/' + width + '.mp4' }]
  })
  current.__reactFiber$test = { memoizedProps: { awemeInfo: {
    awemeId: '77', desc: '当前作品', video: { bitRateList: [rate(640), rate(960), rate(640)] }
  } } }
  const result = douyin([player('https://v1.douyinvod.com/background.mp4', 800), current])
  assert.equal(result.title, '当前作品')
  assert.equal(result.choices.length, 2)
  assert.equal(result.choices[0].video[0], 'https://v1.douyinvod.com/960.mp4')
})

test('抖音支持普通 MP4 播放器，不接受未知站点和空页面', () => {
  const url = 'https://v2.douyinvod.com/a.mp4'
  const result = douyin([player(url, 640)])
  assert.equal(result.choices[0].video[0], url)
  assert.equal(result.title, '详情')
  assert.match(douyin([player('https://v2.douyinvod.com.example.org/a.mp4', 640)]).error, /未找到/)
  assert.match(douyin([]).error, /未检测到/)
})

test('抖音推荐流优先使用播放器地址，只在相同分辨率内合并备用线路', () => {
  const cdn = 'https://v1.douyinvod.com/'
  const rate = (width, path) => ({
    width, height: 600, videoFormat: 'mp4', dataSize: 100,
    playAddr: [{ src: cdn + path }]
  })
  const current = player(cdn + 'playing', 640)
  current.querySelectorAll = () => [
    { src: cdn + 'playing' }, { src: cdn + 'mirror' }, { src: 'https://example.org/video.mp4' }
  ]
  current.__reactFiber$test = { memoizedProps: { awemeInfo: {
    awemeId: '44', desc: '播放中', video: { bitRateList: [
      rate(960, 'high'), rate(640, 'first'), rate(640, 'second')
    ] }
  } } }

  const result = douyin([current], '/?recommend=1')
  assert.equal(result.choices.length, 2)
  assert.equal(result.choices[0].label, '640 × 600')
  assert.deepEqual([...result.choices[0].video], ['playing', 'mirror', 'first', 'second'].map(s => cdn + s))
  assert.equal(result.choices[0].size, undefined)
  assert.deepEqual([...result.choices[1].video], [cdn + 'high'])
  assert.equal(douyin([current], '/video/44').choices[0].label, '960 × 600')
})
