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

alter table public.institution_registration_requests enable row level security;
revoke all on public.institution_registration_requests from anon, authenticated;
grant all on public.institution_registration_requests to service_role;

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
