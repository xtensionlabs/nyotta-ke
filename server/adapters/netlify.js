/* Thin bridge between Netlify Functions (Request/Response) and the framework-free handlers. */

import { forceDriver } from '../core/store.js';

// Netlify's filesystem is read-only, so applications must always go to Netlify Blobs here,
// whatever STORE_DRIVER or other environment variables say.
forceDriver('blobs');

export function netlifyHandler(coreFn, { method }) {
    return async (req, context) => {
        const reply = (status, body) => Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } });

        if (req.method !== method) return reply(405, { error: 'Method not allowed.' });

        const url = new URL(req.url);
        let body = null;
        if (method === 'POST') {
            const text = await req.text();
            if (text.length > 20000) return reply(413, { error: 'Request too large.' });
            try { body = text ? JSON.parse(text) : null; } catch { return reply(400, { error: 'Invalid JSON.' }); }
        }

        const result = await coreFn({
            body,
            query: Object.fromEntries(url.searchParams),
            headers: Object.fromEntries(req.headers),
            ip: req.headers.get('x-nf-client-connection-ip') || (context && context.ip) || ''
        });
        return reply(result.status, result.body);
    };
}
