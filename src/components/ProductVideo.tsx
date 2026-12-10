import { useEffect, useRef, useState } from 'react';

export function ProductVideo({src, poster, title}: {src: string; poster?: string; title: string}) {
  const [opened, setOpened] = useState(false);
  const [failed, setFailed] = useState(false);
  const player = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const video = player.current;
    if (!opened || !video) return;
    let cancelled = false;
    let destroy: (() => void) | undefined;
    if (!/\.m3u8$/i.test(src) || video.canPlayType('application/vnd.apple.mpegurl')) video.src = src;
    else {
      void import('hls.js').then(({default: Hls}) => {
        if (cancelled) return;
        if (!Hls.isSupported()) { setFailed(true); return; }
        const hls = new Hls({enableWorker: false});
        destroy = () => hls.destroy();
        hls.on(Hls.Events.ERROR, (_, error) => { if (error.fatal) setFailed(true); });
        hls.loadSource(src);
        hls.attachMedia(video);
      }).catch(() => { if (!cancelled) setFailed(true); });
    }
    return () => { cancelled = true; destroy?.(); video.removeAttribute('src'); video.load(); };
  }, [opened, src]);
  return <section aria-label="Product demonstration" className="rounded-xl border p-3">
    {opened ? <><video ref={player} controls muted playsInline preload="metadata" poster={poster}
      aria-label={title + ' demonstration'} onError={() => setFailed(true)} className="w-full rounded-lg" />
      {failed && <p role="status">This demonstration could not be played.</p>}
      <button type="button" onClick={() => {setOpened(false); setFailed(false);}}>Close video</button></>
      : <button type="button" className="font-semibold" onClick={() => setOpened(true)}>▷ Watch product demonstration</button>}
  </section>;
}
