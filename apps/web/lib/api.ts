/** Small fetch wrapper for the browser. Calls go to /api/* on the same origin. */
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public fields: Record<string, string> = {},
  ) {
    super(message);
  }
}

export async function api<T>(path: string, init: RequestInit & { json?: unknown; token?: string } = {}): Promise<T> {
  const { json, token, ...rest } = init;
  const res = await fetch(`/api${path}`, {
    ...rest,
    headers: {
      ...(json !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...rest.headers,
    },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
    credentials: "same-origin",
  });
  if (res.status === 204) return undefined as T;
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new ApiError(
      res.status,
      data.error ?? "error",
      data.message ?? "Nešto nije u redu. Pokušajte ponovo.",
      data.fields ?? {},
    );
  }
  return data as T;
}

/** A file from the admin API (e.g. a photo of a customer's document), as the logged-in user. */
export async function adminBlob(path: string): Promise<Blob> {
  const { supabase } = await import("./supabase");
  const { data } = await supabase().auth.getSession();
  if (!data.session) throw new ApiError(401, "unauthorized", "Prijavite se ponovo.");
  const res = await fetch(`/api/admin${path}`, { headers: { Authorization: `Bearer ${data.session.access_token}` }, cache: "no-store" });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new ApiError(res.status, body.error ?? "error", body.message ?? "Dokument se ne može otvoriti.");
  }
  return res.blob();
}

/** Phones' .mov files sometimes come without a type: guess it from the name. */
const videoType = (file: File) =>
  file.type || ({ mp4: "video/mp4", mov: "video/quicktime", webm: "video/webm" } as Record<string, string>)[file.name.split(".").pop()?.toLowerCase() ?? ""] || "video/mp4";

/** One part, with progress in bytes. */
function putPart(url: string, body: Blob, onBytes: (n: number) => void): Promise<string> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.upload.onprogress = (e) => onBytes(e.loaded);
    xhr.onload = () => {
      let data: { etag?: string; message?: string; error?: string } = {};
      try {
        data = JSON.parse(xhr.responseText);
      } catch {}
      if (xhr.status >= 200 && xhr.status < 300 && data.etag) resolve(data.etag);
      else reject(new ApiError(xhr.status, data.error ?? "error", data.message ?? "Dio videa nije poslan."));
    };
    xhr.onerror = () => reject(new ApiError(0, "network", "Veza je prekinuta. Pokušajte ponovo."));
    xhr.send(body);
  });
}

/**
 * Sends a video in parts (see VIDEO_PART_BYTES): `start` asks the API for an
 * upload, each part goes up on its own (tried again up to three times), then
 * the API joins them. Progress is 0–1; the answer is the API's for the video.
 */
async function sendVideoInParts<T>(
  start: (input: { contentType: string; size: number }) => Promise<{ ticket: string; partSize: number; parts: number }>,
  file: File,
  onProgress: (p: number) => void,
): Promise<T> {
  const { ticket, partSize, parts } = await start({ contentType: videoType(file), size: file.size });
  const etags: string[] = [];
  let done = 0;
  for (let n = 1; n <= parts; n++) {
    const blob = file.slice((n - 1) * partSize, n * partSize);
    for (let attempt = 1; ; attempt++) {
      try {
        etags.push(await putPart(`/api/uploads/${ticket}/parts/${n}`, blob, (b) => onProgress((done + b) / file.size)));
        break;
      } catch (e) {
        // A wrong part won't get better by sending it again.
        if (attempt >= 3 || (e instanceof ApiError && e.status >= 400 && e.status < 500)) throw e;
        await new Promise((r) => setTimeout(r, attempt * 2000));
      }
    }
    done += blob.size;
    onProgress(done / file.size);
  }
  return api<T>(`/uploads/${ticket}/complete`, { method: "POST", json: { etags } });
}

/** A video for the admin panel: `path` is the route that starts its upload (…/upload). */
export function adminUploadVideo<T>(path: string, file: File, onProgress: (p: number) => void, extra: object = {}): Promise<T> {
  return sendVideoInParts<T>((input) => adminApi(path, { method: "POST", json: { ...input, ...extra } }), file, onProgress);
}

/**
 * Whether a video looks like it came from a 360° camera: such videos are
 * twice as wide as they are tall. False when the browser can't read it.
 */
export function looksSpherical(file: File): Promise<boolean> {
  return new Promise((resolve) => {
    const v = document.createElement("video");
    const url = URL.createObjectURL(file);
    const done = (yes: boolean) => {
      URL.revokeObjectURL(url);
      resolve(yes);
    };
    const timer = setTimeout(() => done(false), 5000);
    v.preload = "metadata";
    v.muted = true;
    v.onloadedmetadata = () => {
      clearTimeout(timer);
      done(v.videoHeight > 0 && Math.abs(v.videoWidth / v.videoHeight - 2) < 0.05);
    };
    v.onerror = () => {
      clearTimeout(timer);
      done(false);
    };
    v.src = url;
  });
}

/** The same without a login, e.g. from the customer's contract link (its token is in the path). */
export function uploadVideo<T>(path: string, file: File, onProgress: (p: number) => void): Promise<T> {
  return sendVideoInParts<T>((input) => api(path, { method: "POST", json: input }), file, onProgress);
}

/** Calls the admin API as the logged-in Supabase user. */
export async function adminApi<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const { supabase } = await import("./supabase");
  const { data } = await supabase().auth.getSession();
  if (!data.session) throw new ApiError(401, "unauthorized", "Prijavite se ponovo.");
  return api<T>(`/admin${path}`, { ...init, token: data.session.access_token });
}
