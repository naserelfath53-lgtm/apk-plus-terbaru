import { createClient } from 'npm:@supabase/supabase-js@2';
import { corsHeaders, errorResponse, HttpError, jsonResponse, readJson, requiredPassword, requiredText } from '../_shared/http.ts';

const supabaseUrl = Deno.env.get('SUPABASE_URL');
const anonKey = Deno.env.get('SUPABASE_ANON_KEY');
const serviceRoleKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

if (!supabaseUrl || !anonKey || !serviceRoleKey) {
    throw new Error('Supabase function secrets are not configured.');
}

const adminClient = createClient(supabaseUrl, serviceRoleKey, {
    auth: { autoRefreshToken: false, persistSession: false },
});
const authClient = createClient(supabaseUrl, anonKey, {
    auth: { autoRefreshToken: false, persistSession: false },
});

Deno.serve(async (request) => {
    if (request.method === 'OPTIONS') {
        return new Response('ok', { headers: corsHeaders });
    }
    if (request.method !== 'POST') {
        return jsonResponse({ error: 'Method not allowed.' }, 405);
    }

    try {
        const body = await readJson(request);
        if (body.action === 'list-institutions') {
            const { data: institutions, error } = await adminClient
                .from('institutions')
                .select('id, name, slug')
                .order('name');
            if (error) throw error;
            return jsonResponse({ institutions: institutions ?? [] });
        }

        const portal = requiredText(body.portal, 'Jenis akun', 20);
        const password = requiredPassword(body.password, 'Password');
        if (!['admin', 'petugas', 'pengawas', 'santri'].includes(portal)) {
            throw new HttpError(400, 'Jenis akun tidak valid.');
        }

        const loginName = requiredText(body.username, portal === 'santri' ? 'NIS' : 'Username', 50);
        const hasInstitutionId = typeof body.institutionId === 'string';
        const isLegacyStaffLogin = portal === 'petugas' && !hasInstitutionId;
        let institutionQuery = adminClient.from('institutions').select('id, name, slug');
        if (portal === 'admin' || !hasInstitutionId) {
            const institutionSlug = requiredText(body.institutionSlug, 'Kode lembaga', 49).toLowerCase();
            if (!/^[a-z0-9][a-z0-9-]{1,48}$/.test(institutionSlug)) {
                throw new HttpError(400, 'Kode lembaga tidak valid.');
            }
            institutionQuery = institutionQuery.eq('slug', institutionSlug);
        } else {
            const institutionId = requiredText(body.institutionId, 'Nama lembaga', 36);
            if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(institutionId)) {
                throw new HttpError(400, 'Nama lembaga tidak valid.');
            }
            institutionQuery = institutionQuery.eq('id', institutionId);
        }
        const { data: institution, error: institutionError } = await institutionQuery.maybeSingle();
        if (institutionError) throw institutionError;
        if (!institution) throw new HttpError(401, 'Lembaga atau kredensial tidak cocok.');

        let authEmail: string | null = null;
        let staffProfile: Record<string, unknown> | null = null;
        let studentRecord: Record<string, unknown> | null = null;

        if (portal !== 'santri') {
            const username = loginName.toLowerCase();
            const { data: mapping, error: mappingError } = await adminClient
                .from('staff_auth_map')
                .select('user_id, auth_email')
                .eq('institution_id', institution.id)
                .eq('username', username)
                .maybeSingle();
            if (mappingError) throw mappingError;
            if (!mapping) throw new HttpError(401, 'Lembaga atau kredensial tidak cocok.');

            authEmail = mapping.auth_email;
            const { data: member, error: memberError } = await adminClient
                .from('institution_members')
                .select('user_id, username, display_name, job_title, access_role')
                .eq('institution_id', institution.id)
                .eq('user_id', mapping.user_id)
                .maybeSingle();
            if (memberError) throw memberError;
            if (!member) throw new HttpError(401, 'Lembaga atau kredensial tidak cocok.');
            const requiredRole = portal === 'admin'
                ? 'institution_admin'
                : portal === 'pengawas'
                    ? 'supervisor'
                    : 'staff';
            if (!isLegacyStaffLogin && member.access_role !== requiredRole) {
                throw new HttpError(401, 'Jenis akun atau kredensial tidak cocok.');
            }
            staffProfile = {
                id: member.user_id,
                username: member.username,
                name: member.display_name,
                role: member.job_title,
                accessRole: member.access_role,
            };
        } else {
            const nis = loginName.toUpperCase();
            const { data: mapping, error: mappingError } = await adminClient
                .from('student_auth_map')
                .select('auth_email')
                .eq('institution_id', institution.id)
                .eq('nis', nis)
                .maybeSingle();
            if (mappingError) throw mappingError;
            if (!mapping) throw new HttpError(401, 'Lembaga atau kredensial tidak cocok.');
            authEmail = mapping.auth_email;

            const { data: storedData, error: dataError } = await adminClient
                .from('institution_data')
                .select('data')
                .eq('institution_id', institution.id)
                .maybeSingle();
            if (dataError) throw dataError;
            const student = storedData?.data?.santri?.find((item: Record<string, unknown>) => item.nis === nis);
            if (!student) throw new HttpError(401, 'Lembaga atau kredensial tidak cocok.');
            const { pin: _pin, ...publicStudent } = student;
            studentRecord = publicStudent;
        }

        if (!authEmail) throw new Error('Pemetaan email akun tidak ditemukan.');
        const { data: authResult, error: authError } = await authClient.auth.signInWithPassword({
            email: authEmail,
            password,
        });
        if (authError || !authResult.session) {
            throw new HttpError(401, 'Lembaga atau kredensial tidak cocok.');
        }

        if (portal !== 'santri') {
            return jsonResponse({
                portal,
                institution: { id: institution.id, name: institution.name, slug: institution.slug },
                user: staffProfile,
                session: authResult.session,
            });
        }

        const { data: storedData, error: dataError } = await adminClient
            .from('institution_data')
            .select('data')
            .eq('institution_id', institution.id)
            .maybeSingle();
        if (dataError) throw dataError;
        const studentNis = String(studentRecord?.nis || '');
        return jsonResponse({
            portal,
            institution: { id: institution.id, name: institution.name, slug: institution.slug },
            user: studentRecord,
            session: authResult.session,
            data: {
                santri: [studentRecord],
                transactions: (storedData?.data?.transactions || []).filter(
                    (transaction: Record<string, unknown>) => transaction.nis === studentNis,
                ),
                rooms: studentRecord?.room ? [studentRecord.room] : [],
            },
        });
    } catch (error) {
        return errorResponse(error);
    }
});
