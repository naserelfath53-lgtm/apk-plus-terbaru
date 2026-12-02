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

alter table public.app_feedback enable row level security;
revoke all on public.app_feedback from public, anon, authenticated;
grant select on public.app_feedback to authenticated;
grant all on public.app_feedback to service_role;

drop policy if exists app_feedback_read_platform_admin on public.app_feedback;
create policy app_feedback_read_platform_admin
    on public.app_feedback
    for select
    to authenticated
    using (public.is_platform_admin());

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
