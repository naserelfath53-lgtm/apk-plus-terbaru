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
