/* Tiny key/value store with two drivers, so you are not locked into one host:
     file  -> JSON files in DATA_DIR (default ./data). Works on any Node host, VPS or cPanel Node app.
     blobs -> Netlify Blobs. Used automatically on Netlify.
   Choose with STORE_DRIVER=file|blobs. Default: blobs on Netlify, file everywhere else. */

import { promises as fs } from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';

const safe = key => key.replace(/[^a-zA-Z0-9._-]/g, '_');

function fileStore(dir) {
    const fileFor = key => path.join(dir, safe(key) + '.json');
    return {
        async get(key) {
            try { return JSON.parse(await fs.readFile(fileFor(key), 'utf8')); }
            catch (e) { if (e.code === 'ENOENT') return null; throw e; }
        },
        async set(key, value) {
            await fs.mkdir(dir, { recursive: true });
            const target = fileFor(key);
            // Unique per write: two saves of the same record at once must not share a temp file
            const tmp = target + '.' + process.pid + '.' + crypto.randomUUID().slice(0, 8) + '.tmp';
            await fs.writeFile(tmp, JSON.stringify(value));
            // Atomic replace, no half-written files. Windows can briefly refuse the rename while another
            // write to the same file is landing, so retry a few times.
            for (let attempt = 0; ; attempt++) {
                try { await fs.rename(tmp, target); return; }
                catch (e) {
                    if (attempt >= 6 || !['EPERM', 'EBUSY', 'EACCES'].includes(e.code)) {
                        await fs.unlink(tmp).catch(() => {});
                        throw e;
                    }
                    await new Promise(r => setTimeout(r, 10 * (attempt + 1)));
                }
            }
        },
        async list(prefix) {
            try {
                const p = safe(prefix);
                const names = await fs.readdir(dir);
                return names.filter(n => n.startsWith(p) && n.endsWith('.json')).map(n => n.slice(0, -5));
            } catch (e) { if (e.code === 'ENOENT') return []; throw e; }
        }
    };
}

async function blobsStore() {
    const { getStore } = await import('@netlify/blobs');
    // Strong consistency: by default a read can return a copy from before the last write, which made
    // the "payment confirmed" step miss its own just-saved result and skip the SMS.
    const s = getStore({ name: 'hela-loan', consistency: 'strong' });
    return {
        get: key => s.get(key, { type: 'json' }),
        set: (key, value) => s.setJSON(key, value),
        async list(prefix) {
            const { blobs } = await s.list({ prefix });
            return blobs.map(b => b.key);
        }
    };
}

let cached = null;
let forced = null;

/* A host adapter that knows its own environment (e.g. Netlify) can pin the driver,
   so we never depend on guessing from environment variables. */
export function forceDriver(driver) { forced = driver; cached = null; }

export async function getStoreInstance(env = process.env) {
    if (cached) return cached;
    const driver = forced || env.STORE_DRIVER || (env.NETLIFY ? 'blobs' : 'file');
    cached = driver === 'blobs'
        ? await blobsStore()
        : fileStore(env.DATA_DIR || path.join(process.cwd(), 'data'));
    return cached;
}

/* For tests */
export function resetStoreCache() { cached = null; }
