// 只在可见视频旁显示。点击由独立脚本接收，不接受网页提供的下载命令或地址。
;(() => {
  const host = document.createElement('div')
  host.id = 'shizhen-download'
  const root = host.attachShadow({ mode: 'closed' })
  root.innerHTML = `
    <style>
      :host {
        all: initial !important;
        position: fixed !important;
        inset: 32vh 16px auto auto !important;
        z-index: 2147483646 !important;
        pointer-events: none !important;
      }
      button {
        width: 40px;
        height: 40px;
        display: grid;
        place-items: center;
        color: #fff;
        background: linear-gradient(145deg, #467dff, #254bea);
        border: 1px solid #ffffff61;
        border-radius: 13px;
        box-shadow: 0 3px 14px #0a1d5440;
        cursor: pointer;
        pointer-events: auto;
        transition: transform .15s;
      }
      button:hover { transform: translateY(-2px) }
      button:active { transform: scale(.95) }
      button:disabled { cursor: progress; opacity: .75 }
      output {
        position: absolute;
        top: 50%;
        right: 49px;
        transform: translateY(-50%);
        width: max-content;
        max-width: min(270px, 70vw);
        padding: 7px 11px;
        background: #121c31f5;
        color: white;
        border-radius: 9px;
        font: 13px/1.5 "Microsoft YaHei", sans-serif;
        overflow-wrap: anywhere;
      }
      output:empty { display: none }
    </style>
    <button type="button" aria-label="拾帧下载 MP4">
      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">
        <path stroke="#94f1ff" d="M4 15v3q0 2 2 2h12q2 0 2-2v-3"/>
        <path d="M12 3v12m-5-5 5 5 5-5"/>
      </svg>
    </button>
    <output role="status"></output>`
  const button = root.querySelector('button')
  const output = root.querySelector('output')
  let timer
  function status(message, duration) {
    clearTimeout(timer)
    output.textContent = message
    if (duration) timer = setTimeout(() => { output.textContent = '' }, duration)
  }

  button.addEventListener('click', async event => {
    if (!event.isTrusted) return
    event.stopPropagation()
    button.disabled = true
    status('正在识别…')
    try {
      const result = await chrome.runtime.sendMessage({ type: 'quick' })
      if (result.error) throw new Error(result.error)
      status(result.message, 1800)
    } catch (error) {
      status(chrome.runtime.id ? error.message : '扩展已更新，请刷新页面', 4500)
    } finally {
      button.disabled = false
    }
  })

  function supportedPage() {
    const { hostname, pathname } = location
    if (hostname === 'www.douyin.com') return true
    if (hostname === 'www.bilibili.com') return /^\/video\/(BV|av)/i.test(pathname)
    if (hostname === 'v.qq.com') return pathname.endsWith('.html') && pathname !== '/error.html'
    return /^\/(watch$|shorts\/|embed\/|live\/)/.test(pathname)
  }

  let enabled = false
  function sync() {
    const visible = enabled && !document.fullscreenElement && supportedPage() &&
      [...document.querySelectorAll('video')].some(video => {
        const rect = video.getBoundingClientRect()
        return rect.width >= 160 && rect.height >= 90 && rect.bottom > 0 && rect.top < innerHeight &&
          rect.right > 0 && rect.left < innerWidth && getComputedStyle(video).visibility === 'visible'
      })
    if (visible && !host.isConnected) document.documentElement.append(host)
    if (!visible) host.remove()
  }

  const observer = new IntersectionObserver(entries => {
    for (const { target } of entries) {
      if (!target.isConnected) observer.unobserve(target)
    }
    sync()
  })
  function watchVideos() {
    if (!enabled) return
    for (const video of document.querySelectorAll('video')) observer.observe(video)
    sync()
  }
  function setEnabled(value) {
    enabled = value
    if (enabled) watchVideos()
    else {
      observer.disconnect()
      host.remove()
    }
  }
  for (const name of ['loadedmetadata', 'playing', 'fullscreenchange']) {
    document.addEventListener(name, watchVideos, true)
  }
  navigation.addEventListener('currententrychange', watchVideos)
  chrome.storage.local.onChanged.addListener(changes => {
    if (changes.floating) setEnabled(changes.floating.newValue)
  })
  chrome.storage.local.get({ floating: true }).then(prefs => setEnabled(prefs.floating))
})()
