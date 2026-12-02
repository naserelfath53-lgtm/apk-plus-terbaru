export const corsHeaders = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'authorization, apikey, content-type, x-client-info',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

export class HttpError extends Error {
    status: number;

    constructor(status: number, message: string) {
        super(message);
        this.status = status;
    }
}

export function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: { ...corsHeaders, 'Content-Type': 'application/json' },
    });
}

export async function readJson(request: Request): Promise<Record<string, unknown>> {
    try {
        const body = await request.json();
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
            throw new Error('Request body must be an object');
        }
        return body as Record<string, unknown>;
    } catch {
        throw new HttpError(400, 'Request JSON tidak valid.');
    }
}

export function requiredText(value: unknown, label: string, maxLength = 100): string {
    if (typeof value !== 'string') {
        throw new HttpError(400, `${label} wajib diisi.`);
    }
    const text = value.trim();
    if (!text || text.length > maxLength) {
        throw new HttpError(400, `${label} tidak valid.`);
    }
    return text;
}

export function requiredPassword(value: unknown, label: string, minLength = 1, maxLength = 72): string {
    if (typeof value !== 'string' || value.length < minLength || value.length > maxLength) {
        throw new HttpError(400, `${label} tidak valid.`);
    }
    return value;
}

export function errorResponse(error: unknown): Response {
    if (error instanceof HttpError) {
        return jsonResponse({ error: error.message }, error.status);
    }
    if (error && typeof error === 'object' && 'code' in error && error.code === '23505') {
        return jsonResponse({ error: 'Data duplikat. Periksa kode lembaga, username, atau NIS.' }, 409);
    }
    console.error('Edge function failed:', error);
    return jsonResponse({ error: 'Terjadi kesalahan server. Silakan coba lagi.' }, 500);
}
