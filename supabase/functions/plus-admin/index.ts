import { createClient } from 'npm:@supabase/supabase-js@2';
import {
    corsHeaders,
    errorResponse,
    HttpError,
    jsonResponse,
    readJson,
    requiredPassword,
    requiredText,
} from '../_shared/http.ts';

const supabaseUrl = Deno.env.get('SUPABASE_URL');
const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
const bootstrapToken = Deno.env.get('BOOTSTRAP_TOKEN');

if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    throw new Error('Supabase function secrets are not configured.');
}

const serviceClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
});

type MemberInput = {
    username: string;
    password: string;
    name: string;
    jobTitle: string;
    accessRole: 'institution_admin' | 'staff' | 'supervisor';
};

type LegacyImport = {
    data: Record<string, unknown>;
    students: Array<{ nis: string; pin: string }>;
    staff: MemberInput[];
};

function accountEmail(): string {
    return `acct-${crypto.randomUUID()}@plus-login.example.com`;
}

function normalizeUsername(value: unknown): string {
    const username = requiredText(value, 'Username', 30).toLowerCase();
    if (username.length < 3 || !/^[a-z0-9._]+$/.test(username)) {
        throw new HttpError(400, 'Username hanya boleh berisi 3-30 huruf, angka, titik, dan garis bawah.');
    }
    return username;
}

/**
 * Generate slug dari nama lembaga via RPC atomik (sequence + slugify).
 * Slug TIDAK PERNAH dikirim dari client.
 */
async function generateSlug(baseName: string): Promise<string> {
    const { data, error } = await serviceClient.rpc('generate_institution_slug', {
        base_name: baseName,
    });
    if (error) throw new Error(`Gagal generate kode lembaga: ${error.message}`);
    if (!data || typeof data !== 'string') {
        throw new Error('Generate kode lembaga mengembalikan nilai tidak valid.');
    }
    return data;
}

function optionalText(value: unknown, maxLength: number): string {
    return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

function requiredNonNegativeInteger(value: unknown, label: string): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
        throw new HttpError(400, `${label} harus berupa bilangan bulat nol atau lebih.`);
    }
    return value;
}

function institutionStudentPin(institutionName: string): string {
    const words = institutionName.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').match(/[a-z0-9]+/gi) ?? [];
    const initials = words
        .map((word, index) => index === 0 && word.toUpperCase() === 'PP' ? 'PP' : word[0])
        .join('')
        .toUpperCase();
    const fallback = words.join('').slice(0, 3).toUpperCase();
    const abbreviation = (initials.length >= 3 ? initials : fallback.length >= 3 ? fallback : 'LBG').slice(0, 69);
    return `${abbreviation}123`;
}

function getLegacyImport(value: unknown, rootUsername: string): LegacyImport {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new HttpError(400, 'Data lokal tidak valid untuk dipindahkan.');
    }
    const source = value as Record<string, unknown>;
    if (!Array.isArray(source.santri) || !Array.isArray(source.transactions)) {
        throw new HttpError(400, 'Data santri atau mutasi lokal tidak ditemukan.');
    }

    const students: Array<{ nis: string; pin: string }> = [];
    const seenNis = new Set<string>();
    const santri = source.santri.map((entry) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            throw new HttpError(400, 'Ada data santri lokal yang tidak valid.');
        }
        const student = entry as Record<string, unknown>;
        const nis = requiredText(student.nis, 'NIS', 30).toUpperCase();
        const pin = requiredPassword(student.pin, `PIN ${nis}`, 6, 72);
        if (seenNis.has(nis)) throw new HttpError(400, `NIS ${nis} terduplikasi dalam data lokal.`);
        seenNis.add(nis);
        students.push({ nis, pin });

        return {
            nis,
            name: requiredText(student.name, `Nama santri ${nis}`, 100),
            room: requiredText(student.room, `Kamar santri ${nis}`, 100),
            wali: requiredText(student.wali, `Nama wali ${nis}`, 100),
            initialBalance: Number(student.initialBalance) || 0,
            dailyLimit: Number(student.dailyLimit) || 0,
        };
    });

    const transactions = source.transactions.map((entry) => {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            throw new HttpError(400, 'Ada data mutasi lokal yang tidak valid.');
        }
        const transaction = entry as Record<string, unknown>;
        const type = requiredText(transaction.type, 'Jenis mutasi', 20);
        const amount = Number(transaction.amount);
        if ((type !== 'setoran' && type !== 'penarikan') || !Number.isFinite(amount) || amount < 0) {
            throw new HttpError(400, 'Ada nilai mutasi lokal yang tidak valid.');
        }
        return {
            id: requiredText(transaction.id, 'ID mutasi', 80),
            nis: requiredText(transaction.nis, 'NIS mutasi', 30).toUpperCase(),
            type,
            amount,
            category: requiredText(transaction.category, 'Kategori mutasi', 100),
            note: optionalText(transaction.note, 500),
            date: requiredText(transaction.date, 'Tanggal mutasi', 20),
            time: requiredText(transaction.time, 'Waktu mutasi', 20),
            petugas: requiredText(transaction.petugas, 'Nama petugas mutasi', 100),
        };
    });

    const rooms = Array.isArray(source.rooms) ? source.rooms : [];
    const roomNames = new Set<string>();
    for (const student of santri) roomNames.add(student.room);
    for (const room of rooms) {
        roomNames.add(requiredText(room, 'Nama kamar', 100));
    }

    const staff: MemberInput[] = [];
    const seenUsernames = new Set<string>([rootUsername]);
    const untouchedDemoAccounts = new Map<string, string>([
        ['ptg-1', 'naser'],
        ['ptg-2', 'admin'],
        ['ptg-3', 'hamzah'],
        ['ptg-4', 'fatimah'],
        ['ptg-5', 'aminah'],
    ]);
    if (Array.isArray(source.petugas)) {
        for (const entry of source.petugas) {
            if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
                throw new HttpError(400, 'Ada akun petugas lokal yang tidak valid.');
            }
            const person = entry as Record<string, unknown>;
            const username = normalizeUsername(person.username);
            if (person.password === '123456' && untouchedDemoAccounts.get(String(person.id)) === username) continue;
            if (username === rootUsername) continue;
            if (seenUsernames.has(username)) {
                throw new HttpError(400, `Username ${username} terduplikasi dalam data lokal.`);
            }
            seenUsernames.add(username);
            staff.push({
                username,
                password: requiredPassword(person.password, `Password ${username}`, 6, 72),
                name: requiredText(person.name, `Nama petugas ${username}`, 100),
                jobTitle: requiredText(person.role, `Jabatan ${username}`, 100),
                accessRole: 'staff',
            });
        }
    }

    return {
        data: { santri, transactions, rooms: [...roomNames] },
        students,
        staff,
    };
}

async function createAuthUser(password: string): Promise<{ id: string; email: string }> {
    const email = accountEmail();
    const { data, error } = await serviceClient.auth.admin.createUser({
        email,
        password,
        email_confirm: true,
    });
    if (error || !data.user) throw error ?? new Error('Supabase tidak membuat akun Auth.');
    return { id: data.user.id, email };
}

async function deleteAuthUsers(userIds: Set<string>): Promise<void> {
    for (const userId of userIds) {
        const { error } = await serviceClient.auth.admin.deleteUser(userId);
        if (error) console.error('Failed to clean up Auth user:', userId, error);
    }
}

async function removeAuthUser(userId: string, createdUsers?: Set<string>): Promise<void> {
    const { error } = await serviceClient.auth.admin.deleteUser(userId);
    if (error) {
        console.error('Failed to remove Auth user after account setup error:', userId, error);
        throw error;
    }
    createdUsers?.delete(userId);
}

async function createStaffAccount(
    institutionId: string,
    input: MemberInput,
    createdUsers?: Set<string>,
): Promise<string> {
    const auth = await createAuthUser(input.password);
    createdUsers?.add(auth.id);
    const { error: memberError } = await serviceClient.from('institution_members').insert({
        institution_id: institutionId,
        user_id: auth.id,
        username: input.username,
        display_name: input.name,
        job_title: input.jobTitle,
        access_role: input.accessRole,
    });
    if (memberError) {
        try {
            await removeAuthUser(auth.id, createdUsers);
        } catch (cleanupError) {
            console.error('Staff account cleanup failed:', cleanupError);
        }
        throw memberError;
    }

    const { error: mapError } = await serviceClient.from('staff_auth_map').insert({
        institution_id: institutionId,
        user_id: auth.id,
        username: input.username,
        auth_email: auth.email,
    });
    if (mapError) {
        try {
            await removeAuthUser(auth.id, createdUsers);
        } catch (cleanupError) {
            console.error('Staff account cleanup failed:', cleanupError);
        }
        throw mapError;
    }
    return auth.id;
}

async function createStudentAccount(
    institutionId: string,
    nis: string,
    pin: string,
    createdUsers?: Set<string>,
): Promise<void> {
    const auth = await createAuthUser(pin);
    createdUsers?.add(auth.id);
    const { error } = await serviceClient.from('student_auth_map').insert({
        institution_id: institutionId,
        nis,
        user_id: auth.id,
        auth_email: auth.email,
    });
    if (error) {
        try {
            await removeAuthUser(auth.id, createdUsers);
        } catch (cleanupError) {
            console.error('Student account cleanup failed:', cleanupError);
        }
        throw error;
    }
}

async function getCaller(request: Request): Promise<{ id: string }> {
    const authorization = request.headers.get('Authorization');
    if (!authorization?.startsWith('Bearer ')) {
        throw new HttpError(401, 'Sesi login diperlukan.');
    }
    const userClient = createClient(supabaseUrl!, anonKey!, {
        global: { headers: { Authorization: authorization } },
        auth: { autoRefreshToken: false, persistSession: false },
    });
    const { data, error } = await userClient.auth.getUser();
    if (error || !data.user) throw new HttpError(401, 'Sesi login tidak valid.');
    return { id: data.user.id };
}

async function isPlatformAdmin(userId: string): Promise<boolean> {
    const { data, error } = await serviceClient
        .from('platform_admins')
        .select('user_id')
        .eq('user_id', userId)
        .maybeSingle();
    if (error) throw error;
    return Boolean(data);
}

async function canManageInstitution(userId: string, institutionId: string): Promise<boolean> {
    if (await isPlatformAdmin(userId)) return true;
    const { data, error } = await serviceClient
        .from('institution_members')
        .select('access_role')
        .eq('institution_id', institutionId)
        .eq('user_id', userId)
        .maybeSingle();
    if (error) throw error;
    return data?.access_role === 'institution_admin';
}

async function requireInstitutionMember(userId: string, institutionId: string): Promise<void> {
    if (await canManageInstitution(userId, institutionId)) return;
    const { data, error } = await serviceClient
        .from('institution_members')
        .select('user_id, access_role')
        .eq('institution_id', institutionId)
        .eq('user_id', userId)
        .maybeSingle();
    if (error) throw error;
    if (!data) throw new HttpError(403, 'Anda tidak memiliki akses ke lembaga ini.');
    if (data.access_role === 'supervisor') {
        throw new HttpError(403, 'Akun Pengawas hanya dapat melihat data.');
    }
}

async function rejectReadOnlySupervisor(userId: string, institutionId: string): Promise<void> {
    if (await isPlatformAdmin(userId)) return;
    const { data, error } = await serviceClient
        .from('institution_members')
        .select('access_role')
        .eq('institution_id', institutionId)
        .eq('user_id', userId)
        .maybeSingle();
    if (error) throw error;
    if (data?.access_role === 'supervisor') {
        throw new HttpError(403, 'Akun Pengawas hanya dapat melihat data.');
    }
}

/**
 * Buat lembaga baru dengan kode eksplisit atau slug otomatis dari nama.
 */
async function createInstitution(
    name: string,
    admin: MemberInput,
    slug?: string,
): Promise<{ id: string; name: string; slug: string }> {
    const institutionSlug = slug || await generateSlug(name);

    const { data: institution, error: institutionError } = await serviceClient
        .from('institutions')
        .insert({ name, slug: institutionSlug })
        .select('id, name, slug')
        .single();
    if (institutionError || !institution) throw institutionError ?? new Error('Lembaga gagal dibuat.');

    const createdUsers = new Set<string>();
    try {
        await createStaffAccount(institution.id, { ...admin, accessRole: 'institution_admin' }, createdUsers);
        const { error: dataError } = await serviceClient.from('institution_data').insert({
            institution_id: institution.id,
            data: { santri: [], transactions: [], rooms: [] },
        });
        if (dataError) throw dataError;
        return institution;
    } catch (error) {
        const { error: cleanupError } = await serviceClient.from('institutions').delete().eq('id', institution.id);
        if (cleanupError) console.error('Failed to clean up institution after provisioning error:', cleanupError);
        await deleteAuthUsers(createdUsers);
        throw error;
    }
}

function tokenMatches(provided: string, expected: string): boolean {
    if (provided.length !== expected.length) return false;
    let difference = 0;
    for (let index = 0; index < provided.length; index++) {
        difference |= provided.charCodeAt(index) ^ expected.charCodeAt(index);
    }
    return difference === 0;
}

function bytesToHex(bytes: Uint8Array): string {
    return Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function sha256Hex(value: string): Promise<string> {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
    return bytesToHex(new Uint8Array(digest));
}

Deno.serve(async (request) => {
    if (request.method === 'OPTIONS') {
        return new Response('ok', { headers: corsHeaders });
    }
    if (request.method !== 'POST') {
        return jsonResponse({ error: 'Method not allowed.' }, 405);
    }

    try {
        const body = await readJson(request);
        const action = requiredText(body.action, 'Action', 40);

        if (action === 'register-institution') {
            const institutionName = requiredText(body.institutionName, 'Nama lembaga', 100);
            const admin: MemberInput = {
                name: requiredText(body.adminName, 'Nama admin lembaga', 100),
                username: normalizeUsername(body.adminUsername),
                password: requiredPassword(body.password, 'Password admin lembaga', 8, 72),
                jobTitle: 'Admin Lembaga',
                accessRole: 'institution_admin',
            };
            const institutionCode = await generateSlug(institutionName);
            const institution = await createInstitution(institutionName, admin, institutionCode);
            return jsonResponse({ institution, username: admin.username });
        }

        if (action === 'activate-institution-registration') {
            const requestId = requiredText(body.requestId, 'Nomor pendaftaran', 50);
            if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId)) {
                throw new HttpError(400, 'Nomor pendaftaran tidak valid.');
            }
            const institutionCode = requiredText(body.institutionCode, 'Kode lembaga', 49).toLowerCase();
            if (!/^[a-z0-9][a-z0-9-]{1,48}$/.test(institutionCode)) {
                throw new HttpError(400, 'Kode lembaga tidak valid.');
            }
            const password = requiredPassword(body.password, 'Password admin lembaga', 8, 72);
            const { data: claimedRegistration, error: claimError } = await serviceClient.rpc(
                'claim_institution_registration',
                { p_request_id: requestId, p_institution_code_hash: await sha256Hex(institutionCode) },
            );
            if (claimError) throw claimError;
            const registration = Array.isArray(claimedRegistration) ? claimedRegistration[0] : null;
            if (!registration) throw new HttpError(403, 'Nomor pendaftaran atau kode lembaga tidak cocok, atau kode sudah digunakan.');

            let institutionId: string | null = null;
            const createdUsers = new Set<string>();
            try {
                const { data: institution, error: institutionError } = await serviceClient
                    .from('institutions')
                    .insert({ name: registration.institution_name, slug: institutionCode })
                    .select('id, name, slug')
                    .single();
                if (institutionError || !institution) {
                    throw institutionError ?? new Error('Lembaga gagal dibuat.');
                }
                institutionId = institution.id;

                await createStaffAccount(institution.id, {
                    username: registration.admin_username,
                    password,
                    name: registration.admin_name,
                    jobTitle: 'Admin Lembaga',
                    accessRole: 'institution_admin',
                }, createdUsers);
                const { error: dataError } = await serviceClient.from('institution_data').insert({
                    institution_id: institution.id,
                    data: { santri: [], transactions: [], rooms: [] },
                });
                if (dataError) throw dataError;

                const { data: completedRegistration, error: completeError } = await serviceClient
                    .from('institution_registration_requests')
                    .update({
                        status: 'completed',
                        institution_code_hash: null,
                        institution_id: institution.id,
                        updated_at: new Date().toISOString(),
                    })
                    .eq('id', requestId)
                    .eq('status', 'activating')
                    .select('id')
                    .maybeSingle();
                if (completeError) throw completeError;
                if (!completedRegistration) throw new Error('Permintaan pendaftaran tidak dapat diselesaikan.');

                return jsonResponse({ institution, username: registration.admin_username });
            } catch (error) {
                if (institutionId) {
                    const { error: cleanupError } = await serviceClient.from('institutions').delete().eq('id', institutionId);
                    if (cleanupError) console.error('Failed to clean up activated institution:', cleanupError);
                }
                await deleteAuthUsers(createdUsers);
                const { error: releaseError } = await serviceClient.rpc('release_institution_registration', {
                    p_request_id: requestId,
                });
                if (releaseError) console.error('Failed to release institution registration:', releaseError);
                throw error;
            }
        }

        if (action === 'bootstrap-status') {
            const [{ count, error: adminError }, { data: claim, error: claimError }] = await Promise.all([
                serviceClient.from('platform_admins').select('user_id', { count: 'exact', head: true }),
                serviceClient.from('platform_bootstrap_claim').select('singleton').eq('singleton', true).maybeSingle(),
            ]);
            if (adminError) throw adminError;
            if (claimError) throw claimError;
            return jsonResponse({ canBootstrap: (count || 0) === 0 && !claim });
        }

        if (action === 'bootstrap') {
            if (!bootstrapToken) throw new Error('BOOTSTRAP_TOKEN secret is not configured.');
            const providedToken = requiredText(body.bootstrapToken, 'Token setup pertama', 200);
            if (!tokenMatches(providedToken, bootstrapToken)) {
                throw new HttpError(403, 'Token setup pertama tidak cocok.');
            }

            const [{ count, error: adminError }, { data: existingClaim, error: claimError }] = await Promise.all([
                serviceClient.from('platform_admins').select('user_id', { count: 'exact', head: true }),
                serviceClient.from('platform_bootstrap_claim').select('singleton').eq('singleton', true).maybeSingle(),
            ]);
            if (adminError) throw adminError;
            if (claimError) throw claimError;
            if ((count || 0) > 0 || existingClaim) {
                throw new HttpError(409, 'Setup awal sudah pernah dijalankan.');
            }

            const { error: lockError } = await serviceClient.from('platform_bootstrap_claim').insert({ singleton: true });
            if (lockError) throw new HttpError(409, 'Setup awal sedang digunakan atau sudah selesai.');

            let institutionId: string | null = null;
            const createdUsers = new Set<string>();
            try {
                const institutionName = requiredText(body.institutionName, 'Nama lembaga', 100);
                const rootUsername = normalizeUsername(body.username);
                const rootPassword = requiredPassword(body.password, 'Password Super Admin', 8, 72);
                const rootName = requiredText(body.name, 'Nama Super Admin', 100);
                const legacy = getLegacyImport(body.localData, rootUsername);

                // Slug di-generate otomatis — body.institutionSlug diabaikan
                const slug = await generateSlug(institutionName);

                const { data: institution, error: institutionError } = await serviceClient
                    .from('institutions')
                    .insert({ name: institutionName, slug })
                    .select('id, name, slug')
                    .single();
                if (institutionError || !institution) {
                    throw institutionError ?? new Error('Lembaga pertama gagal dibuat.');
                }
                institutionId = institution.id;

                const rootUserId = await createStaffAccount(institution.id, {
                    username: rootUsername,
                    password: rootPassword,
                    name: rootName,
                    jobTitle: 'Super Admin',
                    accessRole: 'institution_admin',
                }, createdUsers);
                const { error: platformAdminError } = await serviceClient
                    .from('platform_admins')
                    .insert({ user_id: rootUserId });
                if (platformAdminError) throw platformAdminError;

                for (const importedStaff of legacy.staff) {
                    await createStaffAccount(institution.id, importedStaff, createdUsers);
                }
                for (const student of legacy.students) {
                    await createStudentAccount(institution.id, student.nis, student.pin, createdUsers);
                }

                const { error: dataError } = await serviceClient.from('institution_data').insert({
                    institution_id: institution.id,
                    data: legacy.data,
                });
                if (dataError) throw dataError;

                return jsonResponse({
                    success: true,
                    institution: { id: institution.id, name: institution.name, slug: institution.slug },
                    importedStudents: legacy.students.length,
                    importedStaff: legacy.staff.length,
                });
            } catch (error) {
                if (institutionId) {
                    const { error: cleanupError } = await serviceClient.from('institutions').delete().eq('id', institutionId);
                    if (cleanupError) console.error('Failed to clean up bootstrap institution:', cleanupError);
                }
                await deleteAuthUsers(createdUsers);
                const { error: claimCleanupError } = await serviceClient
                    .from('platform_bootstrap_claim')
                    .delete()
                    .eq('singleton', true);
                if (claimCleanupError) console.error('Failed to release bootstrap claim:', claimCleanupError);
                throw error;
            }
        }

        const caller = await getCaller(request);

        if (action === 'list-institution-registration-requests') {
            if (!(await isPlatformAdmin(caller.id))) {
                throw new HttpError(403, 'Hanya Super Admin platform yang dapat melihat pendaftaran lembaga.');
            }
            const { data, error } = await serviceClient
                .from('institution_registration_requests')
                .select('id, institution_name, admin_name, admin_username, contact_number, status, created_at')
                .neq('status', 'completed')
                .order('created_at', { ascending: true });
            if (error) throw error;
            return jsonResponse({ registrations: data || [] });
        }

        if (action === 'issue-institution-code') {
            if (!(await isPlatformAdmin(caller.id))) {
                throw new HttpError(403, 'Hanya Super Admin platform yang dapat menerbitkan kode lembaga.');
            }
            const requestId = requiredText(body.requestId, 'Nomor pendaftaran', 50);
            if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(requestId)) {
                throw new HttpError(400, 'Nomor pendaftaran tidak valid.');
            }
            const { data: pendingRegistration, error: pendingError } = await serviceClient
                .from('institution_registration_requests')
                .select('institution_name')
                .eq('id', requestId)
                .in('status', ['pending', 'approved'])
                .maybeSingle();
            if (pendingError) throw pendingError;
            if (!pendingRegistration) throw new HttpError(409, 'Pendaftaran tidak ditemukan atau sudah diaktifkan.');
            const institutionCode = await generateSlug(pendingRegistration.institution_name);
            const { data: registration, error } = await serviceClient
                .from('institution_registration_requests')
                .update({
                    status: 'approved',
                    institution_code_hash: await sha256Hex(institutionCode),
                    updated_at: new Date().toISOString(),
                })
                .eq('id', requestId)
                .in('status', ['pending', 'approved'])
                .select('id')
                .maybeSingle();
            if (error) throw error;
            if (!registration) throw new HttpError(409, 'Pendaftaran tidak ditemukan atau sudah diaktifkan.');
            return jsonResponse({ requestId: registration.id, institutionCode });
        }

        if (action === 'create-institution') {
            if (!(await isPlatformAdmin(caller.id))) {
                throw new HttpError(403, 'Hanya Super Admin platform yang dapat membuat lembaga.');
            }
            const name = requiredText(body.name, 'Nama lembaga', 100);
            const admin: MemberInput = {
                name: requiredText(body.adminName, 'Nama admin lembaga', 100),
                username: normalizeUsername(body.adminUsername),
                password: requiredPassword(body.adminPassword, 'Password admin', 8, 72),
                jobTitle: requiredText(body.adminJobTitle || 'Admin Lembaga', 'Jabatan admin', 100),
                accessRole: 'institution_admin',
            };
            // Slug di-generate otomatis — body.slug diabaikan
            const institution = await createInstitution(name, admin);
            return jsonResponse({ institution });
        }

        const institutionId = requiredText(body.institutionId, 'Lembaga', 50);
        if (action === 'import-students') {
            await requireInstitutionMember(caller.id, institutionId);
            if (!Array.isArray(body.students) || body.students.length === 0 || body.students.length > 200) {
                throw new HttpError(400, 'Impor harus berisi 1 sampai 200 santri.');
            }
            const { data: institution, error: institutionError } = await serviceClient
                .from('institutions')
                .select('name')
                .eq('id', institutionId)
                .maybeSingle();
            if (institutionError) throw institutionError;
            if (!institution) throw new HttpError(404, 'Lembaga tidak ditemukan.');
            const loginPin = institutionStudentPin(institution.name);
            const expectedRevision = requiredNonNegativeInteger(body.expectedRevision, 'Versi data');
            const seenNis = new Set<string>();
            const students = body.students.map((entry, index) => {
                if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
                    throw new HttpError(400, `Data santri baris ${index + 1} tidak valid.`);
                }
                const student = entry as Record<string, unknown>;
                const nis = requiredText(student.nis, `NIS baris ${index + 1}`, 30).toUpperCase();
                if (!/^[A-Z0-9._-]+$/.test(nis)) {
                    throw new HttpError(400, `Format NIS baris ${index + 1} tidak valid.`);
                }
                if (seenNis.has(nis)) throw new HttpError(400, `NIS ${nis} duplikat dalam file.`);
                seenNis.add(nis);
                return {
                    nis,
                    name: requiredText(student.name, `Nama santri baris ${index + 1}`, 100),
                    room: requiredText(student.room, `Kamar baris ${index + 1}`, 100),
                    wali: requiredText(student.wali, `Nama wali baris ${index + 1}`, 100),
                    initialBalance: requiredNonNegativeInteger(student.initialBalance, `Saldo awal baris ${index + 1}`),
                    dailyLimit: requiredNonNegativeInteger(student.dailyLimit, `Batas jajan baris ${index + 1}`),
                    pin: loginPin,
                };
            });

            const { data: storedRow, error: dataError } = await serviceClient
                .from('institution_data')
                .select('data, revision')
                .eq('institution_id', institutionId)
                .maybeSingle();
            if (dataError) throw dataError;
            if (!storedRow) throw new HttpError(404, 'Data lembaga tidak ditemukan.');
            if (storedRow.revision !== expectedRevision) {
                throw new HttpError(409, 'Data lembaga berubah. Muat ulang halaman sebelum mengimpor.');
            }

            const storedData = storedRow.data && typeof storedRow.data === 'object'
                ? storedRow.data as Record<string, unknown>
                : {};
            const currentStudents = Array.isArray(storedData.santri) ? storedData.santri : [];
            const currentNis = new Set(currentStudents
                .filter((student: Record<string, unknown>) => typeof student.nis === 'string')
                .map((student: Record<string, unknown>) => String(student.nis).toUpperCase()));
            for (const student of students) {
                if (currentNis.has(student.nis)) {
                    throw new HttpError(409, `NIS ${student.nis} sudah terdaftar.`);
                }
            }

            const { data: existingAccounts, error: accountLookupError } = await serviceClient
                .from('student_auth_map')
                .select('nis')
                .eq('institution_id', institutionId)
                .in('nis', students.map((student) => student.nis));
            if (accountLookupError) throw accountLookupError;
            if (existingAccounts?.length) {
                throw new HttpError(409, `Akun NIS ${existingAccounts[0].nis} sudah terdaftar.`);
            }

            const createdUsers = new Set<string>();
            try {
                for (let offset = 0; offset < students.length; offset += 10) {
                    const batch = students.slice(offset, offset + 10);
                    const results = await Promise.allSettled(batch.map((student) =>
                        createStudentAccount(institutionId, student.nis, student.pin, createdUsers)
                    ));
                    const failedIndex = results.findIndex((result) => result.status === 'rejected');
                    if (failedIndex !== -1) {
                        const failure = results[failedIndex];
                        const reason = failure.status === 'rejected' ? failure.reason : null;
                        const message = reason instanceof Error ? reason.message : 'Kesalahan tidak diketahui.';
                        throw new HttpError(409, `Akun NIS ${batch[failedIndex].nis} gagal dibuat: ${message}`);
                    }
                }

                const currentRooms = Array.isArray(storedData.rooms) ? storedData.rooms : [];
                const nextData = {
                    ...storedData,
                    santri: [
                        ...currentStudents,
                        ...students.map(({ pin: _pin, ...student }) => student),
                    ],
                    transactions: Array.isArray(storedData.transactions) ? storedData.transactions : [],
                    rooms: [...new Set([...currentRooms, ...students.map((student) => student.room)])],
                };
                const { data: updatedRow, error: updateError } = await serviceClient
                    .from('institution_data')
                    .update({
                        data: nextData,
                        revision: expectedRevision + 1,
                        updated_at: new Date().toISOString(),
                    })
                    .eq('institution_id', institutionId)
                    .eq('revision', expectedRevision)
                    .select('revision')
                    .maybeSingle();
                if (updateError) throw updateError;
                if (!updatedRow) throw new HttpError(409, 'Data berubah saat impor. Akun yang baru dibuat dibatalkan; muat ulang dan coba lagi.');
                return jsonResponse({ imported: students.length, revision: updatedRow.revision, loginPin });
            } catch (error) {
                await deleteAuthUsers(createdUsers);
                throw error;
            }
        }

        if (action === 'create-staff') {
            if (!(await canManageInstitution(caller.id, institutionId))) {
                throw new HttpError(403, 'Hanya admin lembaga yang dapat membuat akun petugas.');
            }
            const accessRole = body.accessRole === undefined ? 'staff' : body.accessRole;
            if (accessRole !== 'staff' && accessRole !== 'supervisor') {
                throw new HttpError(400, 'Jenis akses akun tidak valid.');
            }
            const username = normalizeUsername(body.username);
            const input: MemberInput = {
                username,
                password: requiredPassword(body.password, 'Password petugas', 8, 72),
                name: requiredText(body.name, 'Nama petugas', 100),
                jobTitle: requiredText(body.jobTitle, 'Jabatan petugas', 100),
                accessRole,
            };
            const userId = await createStaffAccount(institutionId, input);
            return jsonResponse({ userId, username });
        }

        if (action === 'create-student') {
            await requireInstitutionMember(caller.id, institutionId);
            const nis = requiredText(body.nis, 'NIS', 30).toUpperCase();
            if (!/^[A-Z0-9._-]+$/.test(nis)) throw new HttpError(400, 'Format NIS tidak valid.');
            const pin = requiredPassword(body.pin, 'PIN santri', 6, 72);
            await createStudentAccount(institutionId, nis, pin);
            return jsonResponse({ nis });
        }

        if (action === 'reset-student-pin') {
            if (!(await isPlatformAdmin(caller.id))) {
                throw new HttpError(403, 'Hanya Super Admin platform yang dapat mengatur ulang PIN santri.');
            }
            const nis = requiredText(body.nis, 'NIS', 30).toUpperCase();
            const pin = requiredPassword(body.pin, 'PIN baru', 6, 72);
            const { data: institutionData, error: dataError } = await serviceClient
                .from('institution_data')
                .select('data')
                .eq('institution_id', institutionId)
                .maybeSingle();
            if (dataError) throw dataError;
            if (!institutionData?.data?.santri?.some((student: Record<string, unknown>) => student.nis === nis)) {
                throw new HttpError(404, 'Data santri tidak ditemukan pada lembaga ini.');
            }
            const { data: studentMapping, error: mappingError } = await serviceClient
                .from('student_auth_map')
                .select('user_id')
                .eq('institution_id', institutionId)
                .eq('nis', nis)
                .maybeSingle();
            if (mappingError) throw mappingError;
            if (!studentMapping) throw new HttpError(404, 'Akun login santri tidak ditemukan.');
            const { error: passwordError } = await serviceClient.auth.admin.updateUserById(studentMapping.user_id, { password: pin });
            if (passwordError) throw passwordError;
            return jsonResponse({ nis });
        }

        if (action === 'update-staff') {
            await rejectReadOnlySupervisor(caller.id, institutionId);
            const userId = requiredText(body.userId, 'Akun petugas', 50);
            const username = normalizeUsername(body.username);
            const name = requiredText(body.name, 'Nama petugas', 100);
            const jobTitle = requiredText(body.jobTitle, 'Jabatan petugas', 100);
            const manager = await canManageInstitution(caller.id, institutionId);
            if (!manager && caller.id !== userId) {
                throw new HttpError(403, 'Anda tidak berhak mengubah akun petugas ini.');
            }

            const { data: target, error: targetError } = await serviceClient
                .from('institution_members')
                .select('user_id, username, display_name, job_title')
                .eq('institution_id', institutionId)
                .eq('user_id', userId)
                .maybeSingle();
            if (targetError) throw targetError;
            if (!target) throw new HttpError(404, 'Akun petugas tidak ditemukan.');

            const { data: duplicate, error: duplicateError } = await serviceClient
                .from('staff_auth_map')
                .select('user_id')
                .eq('institution_id', institutionId)
                .eq('username', username)
                .maybeSingle();
            if (duplicateError) throw duplicateError;
            if (duplicate && duplicate.user_id !== userId) {
                throw new HttpError(409, 'Username sudah digunakan petugas lain.');
            }

            const { error: memberError } = await serviceClient
                .from('institution_members')
                .update({ username, display_name: name, job_title: jobTitle })
                .eq('institution_id', institutionId)
                .eq('user_id', userId);
            if (memberError) throw memberError;

            const { error: mapError } = await serviceClient
                .from('staff_auth_map')
                .update({ username })
                .eq('institution_id', institutionId)
                .eq('user_id', userId);
            if (mapError) {
                const { error: rollbackError } = await serviceClient
                    .from('institution_members')
                    .update({
                        username: target.username,
                        display_name: target.display_name,
                        job_title: target.job_title,
                    })
                    .eq('institution_id', institutionId)
                    .eq('user_id', userId);
                if (rollbackError) console.error('Failed to roll back staff profile update:', rollbackError);
                throw mapError;
            }

            return jsonResponse({ userId, username, name, jobTitle });
        }

        if (action === 'reset-password') {
            await rejectReadOnlySupervisor(caller.id, institutionId);
            const userId = requiredText(body.userId, 'Akun petugas', 50);
            const platformAdmin = await isPlatformAdmin(caller.id);
            if (!platformAdmin && caller.id !== userId) {
                throw new HttpError(403, 'Hanya Super Admin platform yang dapat mengatur ulang password akun petugas lain.');
            }
            const password = requiredPassword(body.password, 'Password baru', 8, 72);
            const { data: target, error: targetError } = await serviceClient
                .from('institution_members')
                .select('user_id')
                .eq('institution_id', institutionId)
                .eq('user_id', userId)
                .maybeSingle();
            if (targetError) throw targetError;
            if (!target) throw new HttpError(404, 'Akun petugas tidak ditemukan.');
            const { error } = await serviceClient.auth.admin.updateUserById(userId, { password });
            if (error) throw error;
            return jsonResponse({ success: true });
        }

        throw new HttpError(400, 'Action tidak dikenal.');
    } catch (error) {
        return errorResponse(error);
    }
});