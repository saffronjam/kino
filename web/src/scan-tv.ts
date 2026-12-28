// Treat scanned data as a code, never as a navigation or an approval.
export function pairingCode(value: string, origin: string) {
  const prefix = origin + '/#pair/'
  if (!value.startsWith(prefix)) return
  const code = value.slice(prefix.length)
  if (/^[A-HJ-NP-Z2-9]{4}-?[A-HJ-NP-Z2-9]{4}$/.test(code)) return code
}

export function scanTV(video: HTMLVideoElement, finish: (code: string, error: string) => void) {
  let stopped = false
  let timer: number
  let stream: MediaStream | undefined
  function stop() {
    stopped = true
    clearTimeout(timer)
    stream?.getTracks().forEach((track) => track.stop())
    video.srcObject = null
    document.removeEventListener('visibilitychange', hidden)
  }
  function hidden() {
    if (document.hidden) {
      stop()
      finish('', '')
    }
  }
  async function start() {
    try {
      stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: 'environment' } } })
      if (stopped) return stop()
      video.srcObject = stream
      const [{ default: decode }] = await Promise.all([import('jsqr'), video.play()])
      if (stopped) return
      const canvas = document.createElement('canvas')
      const context = canvas.getContext('2d', { willReadFrequently: true })!
      const size = 480
      canvas.width = canvas.height = size
      function read() {
        const { videoWidth: w, videoHeight: h } = video
        const side = Math.min(w, h)
        if (side && video.readyState >= 2) {
          context.drawImage(video, (w - side) / 2, (h - side) / 2, side, side, 0, 0, size, size)
          const frame = context.getImageData(0, 0, size, size)
          const qr = decode(frame.data, size, size, { inversionAttempts: 'dontInvert' })
          if (qr) {
            const code = pairingCode(qr.data, location.origin)
            stop()
            finish(code || '', code ? '' : 'Scan a Kino TV code from this server.')
            return
          }
        }
        timer = window.setTimeout(read, 180)
      }
      read()
    } catch {
      if (stopped) return
      stop()
      finish('', 'Camera unavailable. Enter the code from your TV.')
    }
  }
  document.addEventListener('visibilitychange', hidden)
  void start()
  return stop
}
