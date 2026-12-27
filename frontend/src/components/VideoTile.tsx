import { useEffect, useRef, useState } from 'react';
import { FRESHNESS_RULES, ageText, videoFreshness } from '../freshness';
import { useFlagsStore } from '../store/flags.store';
import { useTelemetryStore } from '../store/telemetry.store';
import { useNow } from '../hooks/useNow';
import { TESTIDS } from '../testids';
import { playWhep, type WhepState } from './whep';

type FrameVideo = HTMLVideoElement & {
  requestVideoFrameCallback?: (cb: (now: number, meta: unknown) => void) => number;
  cancelVideoFrameCallback?: (handle: number) => void;
};

export function VideoTile() {
  const selected = useTelemetryStore((s) => s.selectedDeviceId);
  const devices = useTelemetryStore((s) => s.devices);
  const device = devices.find((d) => d.id === selected);
  const droneId = device?.type === 'drone' ? device.id : device?.droneId;
  const video = useTelemetryStore((s) => (droneId ? s.data[droneId]?.video : undefined));
  const bugs = useFlagsStore((s) => s.bugs);
  const wrongStreamBug = bugs.includes('video-wrong-stream');
  const frozenLiveBug = bugs.includes('frozen-video-live');
  const videoRef = useRef<HTMLVideoElement>(null);
  const [state, setState] = useState<WhepState>('connecting');
  const [lastFrameAt, setLastFrameAt] = useState<number | null>(null);
  const [stuckUrl, setStuckUrl] = useState<string | null>(null);
  const lastTimeRef = useRef(-1);
  const now = useNow(250);

  const enabled = video?.enabled === true && !!video.url;
  const targetUrl = enabled ? video?.url ?? null : null;

  // video-wrong-stream mutation: the tile pins the first stream it ever played.
  useEffect(() => {
    if (!wrongStreamBug) {
      if (stuckUrl !== null) setStuckUrl(null);
      return;
    }
    if (targetUrl && stuckUrl === null) setStuckUrl(targetUrl);
  }, [wrongStreamBug, targetUrl, stuckUrl]);

  const effectiveUrl = wrongStreamBug ? stuckUrl ?? targetUrl : targetUrl;

  useEffect(() => {
    const el = videoRef.current;
    if (!enabled || !effectiveUrl || !el) {
      setState('connecting');
      setLastFrameAt(null);
      lastTimeRef.current = -1;
      return;
    }
    setLastFrameAt(null);
    lastTimeRef.current = -1;
    setState('connecting');
    return playWhep(effectiveUrl, el, setState);
  }, [enabled, effectiveUrl]);

  // Watch actual video frames, not just the WebRTC connection state: a frozen
  // stream can keep its connection and look live.
  useEffect(() => {
    const el = videoRef.current as FrameVideo | null;
    if (!el || !enabled || state !== 'playing') return;
    let cancelled = false;
    let frameHandle: number | null = null;
    if (typeof el.requestVideoFrameCallback === 'function') {
      const onFrame = () => {
        if (cancelled) return;
        setLastFrameAt(Date.now());
        frameHandle = el.requestVideoFrameCallback!(onFrame);
      };
      frameHandle = el.requestVideoFrameCallback(onFrame);
    }
    const poll = setInterval(() => {
      if (cancelled) return;
      const t = el.currentTime;
      if (t !== lastTimeRef.current) {
        lastTimeRef.current = t;
        setLastFrameAt(Date.now());
      }
    }, 200);
    return () => {
      cancelled = true;
      clearInterval(poll);
      if (frameHandle !== null && typeof el.cancelVideoFrameCallback === 'function') {
        el.cancelVideoFrameCallback(frameHandle);
      }
    };
  }, [enabled, state, effectiveUrl]);

  const freshness = videoFreshness(enabled, enabled ? state : 'idle', lastFrameAt, now, frozenLiveBug);
  const frameAge = lastFrameAt === null ? null : Math.max(0, now - lastFrameAt);
  const title = enabled
    ? `Video ${freshness}${frameAge !== null ? ` · last frame ${ageText(frameAge)}` : ''} (${FRESHNESS_RULES})`
    : 'Video is not being provided by this drone';

  return (
    <div
      className="video-tile"
      data-testid="video-tile"
      data-device-id={droneId ?? ''}
      data-device-name={device?.name ?? ''}
    >
      <div className="video-header">
        <span data-testid="video-device-label">FPV {device?.name ? `— ${device.name}` : ''}</span>
        <span
          className={`muted video-state video-state-${freshness}`}
          data-testid={TESTIDS.videoState}
          data-freshness={freshness}
          title={title}
        >
          {freshness}
        </span>
      </div>
      {enabled ? (
        <video
          data-testid={TESTIDS.videoPlayer}
          data-state={state}
          data-playing-url={effectiveUrl ?? ''}
          data-target-url={targetUrl ?? ''}
          data-freshness={freshness}
          data-last-frame-age={frameAge === null ? '' : String(Math.round(frameAge))}
          ref={videoRef}
          autoPlay
          muted
          playsInline
          className={`video-player video-freshness-${freshness}`}
        />
      ) : (
        <div
          className="video-placeholder"
          data-testid={TESTIDS.videoPlayer}
          data-state="off"
          data-playing-url=""
          data-target-url=""
          data-freshness="unavailable"
        >
          Video off · unavailable
        </div>
      )}
      <div className="video-foot">
        <span data-testid="video-age">
          {enabled && frameAge !== null ? `last frame ${ageText(frameAge)}` : enabled ? 'waiting for frames' : 'no source'}
        </span>
        <span className="video-rules">{FRESHNESS_RULES}</span>
      </div>
    </div>
  );
}
