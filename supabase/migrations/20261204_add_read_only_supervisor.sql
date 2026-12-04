alter table public.institution_members
    drop constraint if exists institution_members_access_role_check;

alter table public.institution_members
    add constraint institution_members_access_role_check
    check (access_role in ('institution_admin', 'staff', 'supervisor'));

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

revoke all on function public.can_write_institution_data(uuid) from public;
grant execute on function public.can_write_institution_data(uuid) to authenticated;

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
