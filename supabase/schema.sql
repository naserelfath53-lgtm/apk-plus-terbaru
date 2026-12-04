create extension if not exists pgcrypto;

create table if not exists public.institutions (
    id uuid primary key default gen_random_uuid(),
    name text not null check (length(trim(name)) > 0),
    slug text not null unique check (slug = lower(slug) and slug ~ '^[a-z0-9][a-z0-9-]{1,48}$'),
    created_at timestamptz not null default now()
);

create sequence if not exists public.institution_code_number_seq;

do $$
declare
    sequence_called boolean;
    highest_existing_number bigint;
begin
    select is_called into sequence_called
    from public.institution_code_number_seq;

    if not sequence_called then
        select max((regexp_match(slug, '-([0-9]+)$'))[1]::bigint)
        into highest_existing_number
        from public.institutions
        where slug ~ '-[0-9]+$';

        if highest_existing_number is not null and highest_existing_number > 0 then
            perform setval('public.institution_code_number_seq', highest_existing_number, true);
        end if;
    end if;
end;
$$;

create or replace function public.generate_institution_slug(base_name text)
returns text
language plpgsql
security definer
set search_path = ''
as $$
declare
    base_slug text;
    serial_number bigint;
    serial_suffix text;
begin
    base_slug := trim(both '-' from regexp_replace(lower(trim(coalesce(base_name, ''))), '[^a-z0-9]+', '-', 'g'));
    if base_slug = '' then
        base_slug := 'lembaga';
    end if;

    serial_number := nextval('public.institution_code_number_seq'::regclass);
    serial_suffix := lpad(serial_number::text, greatest(6, length(serial_number::text)), '0');
    base_slug := trim(both '-' from left(base_slug, 48 - length(serial_suffix)));
    if base_slug = '' then
        base_slug := 'lembaga';
    end if;

    return base_slug || '-' || serial_suffix;
end;
$$;

revoke all on function public.generate_institution_slug(text) from public;
grant execute on function public.generate_institution_slug(text) to service_role;

create table if not exists public.institution_members (
    institution_id uuid not null references public.institutions(id) on delete cascade,
    user_id uuid not null references auth.users(id) on delete cascade,
    username text not null check (username = lower(username) and username ~ '^[a-z0-9._]+$'),
    display_name text not null check (length(trim(display_name)) > 0),
    job_title text not null default 'Kasir/Pengelola',
    access_role text not null default 'staff' check (access_role in ('institution_admin', 'staff', 'supervisor')),
    created_at timestamptz not null default now(),
    primary key (institution_id, user_id)
);

create unique index if not exists institution_members_username_unique
    on public.institution_members (institution_id, username);

create table if not exists public.institution_data (
    institution_id uuid primary key references public.institutions(id) on delete cascade,
    data jsonb not null default '{"santri":[],"transactions":[],"rooms":[]}'::jsonb
        check (jsonb_typeof(data) = 'object'),
    revision bigint not null default 0,
    updated_at timestamptz not null default now()
);

create table if not exists public.platform_admins (
    user_id uuid primary key references auth.users(id) on delete cascade,
    created_at timestamptz not null default now()
);

create table if not exists public.platform_bootstrap_claim (
    singleton boolean primary key default true check (singleton),
    claimed_at timestamptz not null default now()
);

create table if not exists public.institution_registration_requests (
    id uuid primary key default gen_random_uuid(),
    institution_name text not null check (length(trim(institution_name)) between 1 and 100),
    admin_name text not null check (length(trim(admin_name)) between 1 and 100),
    admin_username text not null check (admin_username = lower(admin_username) and admin_username ~ '^[a-z0-9._]{3,30}$'),
    contact_number text not null check (contact_number ~ '^\+?[0-9][0-9 ()-]{5,23}$'),
    status text not null default 'pending' check (status in ('pending', 'approved', 'activating', 'completed')),
    institution_code_hash text,
    institution_id uuid references public.institutions(id) on delete set null,
    created_at timestamptz not null default now(),
    updated_at timestamptz not null default now()
);

create table if not exists public.app_feedback (
    id uuid primary key default gen_random_uuid(),
    institution_id uuid not null references public.institutions(id) on delete cascade,
    institution_name text not null,
    submitted_by uuid not null references auth.users(id) on delete cascade,
    reporter_name text not null,
    reporter_role text not null,
    category text not null check (category in ('Bug / Error', 'Kemudahan Penggunaan', 'Permintaan Fitur', 'Lainnya')),
    message text not null check (length(trim(message)) between 10 and 2000),
    created_at timestamptz not null default now()
);

create index if not exists app_feedback_created_at_idx
    on public.app_feedback (created_at desc);

create table if not exists public.staff_auth_map (
    institution_id uuid not null,
    user_id uuid not null,
    username text not null check (username = lower(username)),
    auth_email text not null unique,
    created_at timestamptz not null default now(),
    primary key (institution_id, username),
    unique (institution_id, user_id),
    foreign key (institution_id, user_id)
        references public.institution_members(institution_id, user_id) on delete cascade
);

create table if not exists public.student_auth_map (
    institution_id uuid not null references public.institutions(id) on delete cascade,
    nis text not null check (nis = upper(nis)),
    user_id uuid not null unique references auth.users(id) on delete cascade,
    auth_email text not null unique,
    created_at timestamptz not null default now(),
    primary key (institution_id, nis)
);

create or replace function public.is_platform_admin()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
    select exists (
        select 1
        from public.platform_admins
        where user_id = (select auth.uid())
    );
$$;

create or replace function public.is_institution_member(target_institution_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
    select public.is_platform_admin() or exists (
        select 1
        from public.institution_members
        where institution_id = target_institution_id
          and user_id = (select auth.uid())
    );
$$;

create or replace function public.can_write_institution_data(target_institution_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
    select public.is_platform_admin() or exists (
        select 1
        from public.institution_members
        where institution_id = target_institution_id
          and user_id = (select auth.uid())
          and access_role in ('institution_admin', 'staff')
    );
$$;

revoke all on function public.is_platform_admin() from public;
revoke all on function public.is_institution_member(uuid) from public;
revoke all on function public.can_write_institution_data(uuid) from public;
grant execute on function public.is_platform_admin() to authenticated;
grant execute on function public.is_institution_member(uuid) to authenticated;
grant execute on function public.can_write_institution_data(uuid) to authenticated;

create or replace function public.submit_app_feedback(
    p_institution_id uuid,
    p_category text,
    p_message text
)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
    caller_id uuid := auth.uid();
    institution_label text;
    reporter_label text;
    reporter_type text;
    student_nis text;
    recent_count integer;
    feedback_id uuid;
begin
    if caller_id is null then
        raise exception 'Silakan masuk ke akun aplikasi terlebih dahulu.';
    end if;

    if p_category not in ('Bug / Error', 'Kemudahan Penggunaan', 'Permintaan Fitur', 'Lainnya') then
        raise exception 'Kategori saran tidak valid.';
    end if;

    if length(trim(coalesce(p_message, ''))) not between 10 and 2000 then
        raise exception 'Saran harus berisi 10 sampai 2000 karakter.';
    end if;

    select institution.name
    into institution_label
    from public.institutions as institution
    where institution.id = p_institution_id;

    if not found then
        raise exception 'Lembaga tidak ditemukan.';
    end if;

    select member.display_name
    into reporter_label
    from public.institution_members as member
    where member.institution_id = p_institution_id
      and member.user_id = caller_id;

    if found then
        reporter_type := 'Petugas';
    elsif public.is_platform_admin() then
        reporter_label := 'Super Admin';
        reporter_type := 'Super Admin';
    else
        select student_mapping.nis
        into student_nis
        from public.student_auth_map as student_mapping
        where student_mapping.institution_id = p_institution_id
          and student_mapping.user_id = caller_id;

        if not found then
            raise exception 'Akun tidak terdaftar pada lembaga ini.';
        end if;

        select student->>'name'
        into reporter_label
        from public.institution_data as institution_data
        cross join lateral jsonb_array_elements(
            case
                when jsonb_typeof(institution_data.data->'santri') = 'array'
                    then institution_data.data->'santri'
                else '[]'::jsonb
            end
        ) as students(student)
        where institution_data.institution_id = p_institution_id
          and student->>'nis' = student_nis
        limit 1;

        reporter_label := coalesce(reporter_label, student_nis);
        reporter_type := 'Santri / Wali';
    end if;

    select count(*)::integer
    into recent_count
    from public.app_feedback as feedback
    where feedback.submitted_by = caller_id
      and feedback.created_at >= now() - interval '1 hour';

    if recent_count >= 5 then
        raise exception 'Batas pengiriman saran tercapai. Coba lagi satu jam lagi.';
    end if;

    insert into public.app_feedback (
        institution_id,
        institution_name,
        submitted_by,
        reporter_name,
        reporter_role,
        category,
        message
    )
    values (
        p_institution_id,
        institution_label,
        caller_id,
        reporter_label,
        reporter_type,
        p_category,
        trim(p_message)
    )
    returning id into feedback_id;

    return feedback_id;
end;
$$;

revoke all on function public.submit_app_feedback(uuid, text, text) from public, anon;
grant execute on function public.submit_app_feedback(uuid, text, text) to authenticated;

alter table public.institutions enable row level security;
alter table public.institution_members enable row level security;
alter table public.institution_data enable row level security;
alter table public.platform_admins enable row level security;
alter table public.platform_bootstrap_claim enable row level security;
alter table public.institution_registration_requests enable row level security;
alter table public.app_feedback enable row level security;
alter table public.staff_auth_map enable row level security;
alter table public.student_auth_map enable row level security;
revoke all on public.institution_registration_requests from anon, authenticated;
revoke all on public.app_feedback from public, anon, authenticated;

drop policy if exists institutions_read_member on public.institutions;
create policy institutions_read_member
    on public.institutions
    for select
    to authenticated
    using (public.is_institution_member(id));

drop policy if exists members_read_same_institution on public.institution_members;
create policy members_read_same_institution
    on public.institution_members
    for select
    to authenticated
    using (public.is_institution_member(institution_id));

drop policy if exists institution_data_read_member on public.institution_data;
create policy institution_data_read_member
    on public.institution_data
    for select
    to authenticated
    using (public.is_institution_member(institution_id));

drop policy if exists institution_data_insert_member on public.institution_data;
create policy institution_data_insert_member
    on public.institution_data
    for insert
    to authenticated
    with check (public.can_write_institution_data(institution_id));

drop policy if exists institution_data_update_member on public.institution_data;
create policy institution_data_update_member
    on public.institution_data
    for update
    to authenticated
    using (public.can_write_institution_data(institution_id))
    with check (public.can_write_institution_data(institution_id));

drop policy if exists app_feedback_read_platform_admin on public.app_feedback;
create policy app_feedback_read_platform_admin
    on public.app_feedback
    for select
    to authenticated
    using (public.is_platform_admin());

grant select on public.institutions, public.institution_members, public.institution_data to authenticated;
grant select on public.app_feedback to authenticated;
grant insert, update on public.institution_data to authenticated;
grant all on public.institutions, public.institution_members, public.institution_data,
    public.platform_admins, public.platform_bootstrap_claim, public.institution_registration_requests, public.staff_auth_map,
    public.student_auth_map, public.app_feedback to service_role;

create or replace function public.prevent_supervisor_feedback_write()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
    if exists (
        select 1
        from public.institution_members
        where institution_id = new.institution_id
          and user_id = (select auth.uid())
          and access_role = 'supervisor'
    ) and not public.is_platform_admin() then
        raise exception 'Akun Pengawas hanya dapat melihat data.';
    end if;

    return new;
end;
$$;

revoke all on function public.prevent_supervisor_feedback_write() from public, anon, authenticated;

drop trigger if exists prevent_supervisor_feedback_write on public.app_feedback;
create trigger prevent_supervisor_feedback_write
    before insert on public.app_feedback
    for each row
    execute function public.prevent_supervisor_feedback_write();

create or replace function public.claim_institution_registration(p_request_id uuid, p_institution_code_hash text)
returns table (id uuid, institution_name text, admin_name text, admin_username text)
language sql
security definer
set search_path = ''
as $$
    update public.institution_registration_requests as registration
    set status = 'activating', updated_at = now()
    where registration.id = p_request_id
      and registration.status = 'approved'
      and registration.institution_code_hash = p_institution_code_hash
    returning registration.id, registration.institution_name, registration.admin_name, registration.admin_username;
$$;

create or replace function public.release_institution_registration(p_request_id uuid)
returns void
language sql
security definer
set search_path = ''
as $$
    update public.institution_registration_requests
    set status = 'approved', updated_at = now()
    where id = p_request_id and status = 'activating';
$$;

revoke all on function public.claim_institution_registration(uuid, text) from public;
revoke all on function public.release_institution_registration(uuid) from public;
grant execute on function public.claim_institution_registration(uuid, text) to service_role;
grant execute on function public.release_institution_registration(uuid) to service_role;
