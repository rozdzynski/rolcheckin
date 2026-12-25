-- Instructors can only add an "own class" check-in for classes they're assigned to (admins can add any).
create or replace function public.rol_teaches(p_class text, p_instr text)
returns boolean language sql stable security definer set search_path to '' as $$
  select exists(select 1 from public."ROLClasses" c where c.id::text=p_class and coalesce(c.instructors,'[]')::jsonb ? p_instr)
$$;
revoke all on function public.rol_teaches(text,text) from public, anon;
grant execute on function public.rol_teaches(text,text) to authenticated;

drop policy if exists rol_ci_add on public."ROLCheckins";
create policy rol_ci_add on public."ROLCheckins" for insert to authenticated with check (
  (select public.rol_is_admin()) or (
    "instructorId" = (select public.rol_me_id())
    and coalesce(type,'own') <> 'extra'
    and (coalesce(type,'own') <> 'own' or public.rol_teaches("classId","instructorId"))
  ));

drop policy if exists rol_ci_edit on public."ROLCheckins";
create policy rol_ci_edit on public."ROLCheckins" for update to authenticated
using ((select public.rol_is_admin()) or ("instructorId" = (select public.rol_me_id()) and coalesce(type,'own') <> 'extra'))
with check (
  (select public.rol_is_admin()) or (
    "instructorId" = (select public.rol_me_id())
    and coalesce(type,'own') <> 'extra'
    and (coalesce(type,'own') <> 'own' or public.rol_teaches("classId","instructorId"))
  ));
