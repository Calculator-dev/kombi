"use client";

import { useEffect, useRef, useState } from "react";

export interface Video360Texts {
  hint: string;
  play: string;
  pause: string;
  mute: string;
  unmute: string;
  fullscreen: string;
  gyro: string;
  gyroOff: string;
  flat: string;
}

/**
 * A 360° video (equirectangular, from a 360° camera) you can look around in:
 * drag (or move the phone) to turn, pinch or scroll to zoom. The video is
 * painted on the inside of a sphere with three.js, loaded only here. Without
 * WebGL, or when the video's server doesn't allow it to be drawn (CORS), it
 * falls back to a plain player.
 */
export function Video360({ url, contentType, label, texts }: { url: string; contentType: string; label: string; texts: Video360Texts }) {
  const box = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const gyroRef = useRef(false);
  const [playing, setPlaying] = useState(false);
  const [muted, setMuted] = useState(true);
  const [gyro, setGyro] = useState(false);
  const [canGyro, setCanGyro] = useState(false);
  const [flat, setFlat] = useState(false);
  const [moved, setMoved] = useState(false);

  useEffect(() => {
    const el = box.current;
    if (!el || flat) return;
    let stop = () => {};
    let cancelled = false;

    (async () => {
      const THREE = await import("three");
      if (cancelled) return;
      let renderer: InstanceType<typeof THREE.WebGLRenderer>;
      try {
        renderer = new THREE.WebGLRenderer({ antialias: true });
      } catch {
        setFlat(true);
        return;
      }
      const video = document.createElement("video");
      video.crossOrigin = "anonymous";
      video.src = url;
      video.loop = true;
      video.muted = true;
      video.playsInline = true;
      video.preload = "metadata";
      videoRef.current = video;
      video.onplay = () => setPlaying(true);
      video.onpause = () => setPlaying(false);
      video.onvolumechange = () => setMuted(video.muted);

      // A video from another server that doesn't send CORS headers can be played but not drawn.
      video.addEventListener(
        "loadeddata",
        () => {
          try {
            const c = document.createElement("canvas");
            c.width = c.height = 2;
            const ctx = c.getContext("2d")!;
            ctx.drawImage(video, 0, 0, 2, 2);
            ctx.getImageData(0, 0, 1, 1);
          } catch {
            setFlat(true);
          }
        },
        { once: true },
      );

      renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
      renderer.outputColorSpace = THREE.SRGBColorSpace;
      el.prepend(renderer.domElement);
      const scene = new THREE.Scene();
      const camera = new THREE.PerspectiveCamera(75, 1, 0.1, 1100);
      const geometry = new THREE.SphereGeometry(500, 64, 40);
      geometry.scale(-1, 1, 1); // look at the inside
      const texture = new THREE.VideoTexture(video);
      texture.colorSpace = THREE.SRGBColorSpace;
      const mesh = new THREE.Mesh(geometry, new THREE.MeshBasicMaterial({ map: texture }));
      scene.add(mesh);

      const size = () => {
        const w = el.clientWidth;
        const h = el.clientHeight;
        renderer.setSize(w, h);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
      };
      size();
      const ro = new ResizeObserver(size);
      ro.observe(el);

      // Looking around: longitude/latitude in degrees, from dragging. 360° cameras put
      // what's in front in the middle of the frame, so that's where the view starts.
      let lon = 180;
      let lat = 0;
      const pointers = new Map<number, { x: number; y: number }>();
      let pinch = 0;
      const canvas = renderer.domElement;
      const down = (e: PointerEvent) => {
        canvas.setPointerCapture(e.pointerId);
        pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      };
      const move = (e: PointerEvent) => {
        const p = pointers.get(e.pointerId);
        if (!p) return;
        if (pointers.size === 2) {
          const [a, b] = [...pointers.values()];
          const before = Math.hypot(a!.x - b!.x, a!.y - b!.y);
          p.x = e.clientX;
          p.y = e.clientY;
          const [c, d] = [...pointers.values()];
          const after = Math.hypot(c!.x - d!.x, c!.y - d!.y);
          if (pinch) zoom((before - after) * 0.15);
          pinch = after;
          return;
        }
        if (!gyroRef.current) {
          const k = camera.fov / el.clientHeight;
          lon -= (e.clientX - p.x) * k;
          lat = Math.max(-85, Math.min(85, lat + (e.clientY - p.y) * k));
        }
        p.x = e.clientX;
        p.y = e.clientY;
        setMoved(true);
      };
      const up = (e: PointerEvent) => {
        pointers.delete(e.pointerId);
        pinch = 0;
      };
      const zoom = (d: number) => {
        camera.fov = Math.max(35, Math.min(95, camera.fov + d));
        camera.updateProjectionMatrix();
      };
      const wheel = (e: WheelEvent) => {
        e.preventDefault();
        zoom(e.deltaY * 0.05);
      };
      canvas.addEventListener("pointerdown", down);
      canvas.addEventListener("pointermove", move);
      canvas.addEventListener("pointerup", up);
      canvas.addEventListener("pointercancel", up);
      canvas.addEventListener("wheel", wheel, { passive: false });

      // Moving the phone: the device's orientation turns the view.
      const euler = new THREE.Euler();
      const q0 = new THREE.Quaternion();
      const q1 = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5)); // camera looks out the back of the device
      const zee = new THREE.Vector3(0, 0, 1);
      let orient: { alpha: number; beta: number; gamma: number } | null = null;
      const onOrient = (e: DeviceOrientationEvent) => {
        if (e.alpha === null) return;
        orient = { alpha: e.alpha, beta: e.beta ?? 0, gamma: e.gamma ?? 0 };
      };
      window.addEventListener("deviceorientation", onOrient);
      if (typeof DeviceOrientationEvent !== "undefined" && matchMedia("(pointer: coarse)").matches) setCanGyro(true);

      const target = new THREE.Vector3();
      let frame = 0;
      const render = () => {
        frame = requestAnimationFrame(render);
        if (gyroRef.current && orient) {
          const rad = THREE.MathUtils.degToRad;
          const screenAngle = rad(window.screen.orientation?.angle ?? 0);
          euler.set(rad(orient.beta), rad(orient.alpha), -rad(orient.gamma), "YXZ");
          camera.quaternion.setFromEuler(euler);
          camera.quaternion.multiply(q1);
          camera.quaternion.multiply(q0.setFromAxisAngle(zee, -screenAngle));
        } else {
          const phi = THREE.MathUtils.degToRad(90 - lat);
          const theta = THREE.MathUtils.degToRad(lon);
          target.set(Math.sin(phi) * Math.cos(theta), Math.cos(phi), Math.sin(phi) * Math.sin(theta));
          camera.lookAt(target);
        }
        renderer.render(scene, camera);
      };
      render();

      stop = () => {
        cancelAnimationFrame(frame);
        ro.disconnect();
        window.removeEventListener("deviceorientation", onOrient);
        video.pause();
        video.removeAttribute("src");
        video.load();
        texture.dispose();
        geometry.dispose();
        renderer.dispose();
        renderer.domElement.remove();
        videoRef.current = null;
      };
    })();

    return () => {
      cancelled = true;
      stop();
    };
  }, [url, flat]);

  useEffect(() => {
    gyroRef.current = gyro;
  }, [gyro]);

  if (flat) {
    return (
      <div className="video-360-flat">
        <video className="spin-video" controls playsInline preload="metadata" aria-label={label}>
          <source src={url} type={contentType === "video/quicktime" ? "video/mp4" : contentType} />
        </video>
        <p className="caption">{texts.flat}</p>
      </div>
    );
  }

  const toggle = () => {
    const v = videoRef.current;
    if (!v) return;
    if (v.paused) void v.play();
    else v.pause();
  };

  async function toggleGyro() {
    if (gyro) return setGyro(false);
    // iPhone asks the visitor first.
    const D = DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> };
    if (D.requestPermission && (await D.requestPermission().catch(() => "denied")) !== "granted") return;
    setGyro(true);
  }

  return (
    <div className="video-360" ref={box} role="application" aria-label={label}>
      {!moved && <span className="video-360-hint" aria-hidden="true">⟲ {texts.hint}</span>}
      {!playing && (
        <button type="button" className="video-360-play" onClick={toggle} aria-label={texts.play}>
          ▶
        </button>
      )}
      <div className="video-360-bar">
        <button type="button" onClick={toggle}>{playing ? texts.pause : texts.play}</button>
        <button type="button" onClick={() => videoRef.current && (videoRef.current.muted = !videoRef.current.muted)}>
          {muted ? texts.unmute : texts.mute}
        </button>
        {canGyro && (
          <button type="button" aria-pressed={gyro} onClick={() => void toggleGyro()}>
            {gyro ? texts.gyroOff : texts.gyro}
          </button>
        )}
        <button type="button" onClick={() => (document.fullscreenElement ? void document.exitFullscreen() : void box.current?.requestFullscreen?.())}>
          {texts.fullscreen}
        </button>
      </div>
    </div>
  );
}
