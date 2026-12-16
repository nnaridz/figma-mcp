import http, { type IncomingMessage } from "node:http";
import https from "node:https";
import { useAgent } from "request-filtering-agent";

export const MAX_IMAGE_BYTES = 32 * 1024 * 1024;
const IMAGE_FETCH_TIMEOUT_MS = 15_000;
const MAX_IMAGE_REDIRECTS = 5;

/**
 * Fetches image bytes from a remote URL with redirect and timeout limits.
 * @param source - HTTP or HTTPS image URL.
 * @returns Raw image bytes.
 */
export async function fetchImageBytes(source: string): Promise<Buffer> {
  const signal = AbortSignal.timeout(IMAGE_FETCH_TIMEOUT_MS);
  try {
    return await downloadImage(new URL(source), signal);
  } catch (err) {
    if (signal.aborted) {
      throw new Error(`Timed out fetching image after ${IMAGE_FETCH_TIMEOUT_MS}ms`);
    }
    throw err;
  }
}

/**
 * Follows redirects and reads the final image body.
 * @param source - HTTP or HTTPS image URL.
 * @param signal - Aborts the in-flight request and body read.
 * @returns Raw image bytes.
 */
async function downloadImage(source: URL, signal: AbortSignal): Promise<Buffer> {
  let url = source;
  let redirects = 0;

  while (true) {
    const resp = await requestPublicImage(url, signal);
    try {
      const status = resp.statusCode ?? 0;
      if (status >= 300 && status < 400) {
        const location = resp.headers.location;
        if (!location) {
          throw new Error(`Image redirect missing Location header: ${status}`);
        }
        redirects += 1;
        if (redirects > MAX_IMAGE_REDIRECTS) {
          throw new Error(`Image fetch exceeded ${MAX_IMAGE_REDIRECTS} redirects`);
        }
        url = new URL(location, url);
        continue;
      }

      if (status < 200 || status >= 300) {
        throw new Error(`Failed to fetch image: ${status} ${resp.statusMessage ?? ""}`);
      }

      const encoding = resp.headers["content-encoding"];
      if (encoding && encoding !== "identity") {
        throw new Error(`Unsupported image Content-Encoding: ${encoding}`);
      }

      const contentLength = resp.headers["content-length"];
      if (contentLength !== undefined) {
        const size = Number(contentLength);
        if (!Number.isFinite(size) || size < 0) {
          throw new Error("Invalid image Content-Length header");
        }
        if (size > MAX_IMAGE_BYTES) {
          throw new Error(`Image exceeds ${MAX_IMAGE_BYTES} bytes`);
        }
      }

      return await readBoundedResponse(resp, MAX_IMAGE_BYTES);
    } finally {
      resp.destroy();
    }
  }
}

/**
 * Sends a GET request that can only connect to public addresses. The request-filtering agent
 * checks literal IPs and every DNS answer at connect time, which also defeats DNS rebinding.
 * @param url - HTTP or HTTPS URL to request.
 * @param signal - Aborts the request.
 * @returns The response, with its body not yet read.
 */
async function requestPublicImage(url: URL, signal: AbortSignal): Promise<IncomingMessage> {
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new Error("Image URL must use http or https");
  }

  const client = url.protocol === "https:" ? https : http;
  return new Promise((resolve, reject) => {
    client
      .get(
        url,
        {
          agent: useAgent(url.href),
          signal,
          headers: { "accept-encoding": "identity", "user-agent": "figma-mcp-bridge" },
        },
        resolve
      )
      .on("error", reject);
  });
}

/**
 * Reads a response body up to a maximum byte limit.
 * @param resp - HTTP response with an unread body.
 * @param maxBytes - Maximum number of bytes to accept.
 * @returns Concatenated response bytes.
 */
async function readBoundedResponse(resp: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of resp) {
    const bytes = Buffer.from(chunk);
    total += bytes.length;
    if (total > maxBytes) {
      throw new Error(`Image exceeds ${maxBytes} bytes`);
    }
    chunks.push(bytes);
  }
  return Buffer.concat(chunks, total);
}
