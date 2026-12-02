create table if not exists public.platform_bootstrap_claim (
    singleton boolean primary key default true check (singleton),
    claimed_at timestamptz not null default now()
);

create table if not exists public.student_auth_map (
    institution_id uuid not null references public.institutions(id) on delete cascade,
    nis text not null check (nis = upper(nis)),
    user_id uuid not null unique references auth.users(id) on delete cascade,
    auth_email text not null unique,
    created_at timestamptz not null default now(),
    primary key (institution_id, nis)
);

alter table public.platform_bootstrap_claim enable row level security;
alter table public.student_auth_map enable row level security;

grant all on public.platform_bootstrap_claim, public.student_auth_map to service_role;
