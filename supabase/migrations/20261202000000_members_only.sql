-- Sans is private for now: only approved accounts can see maps or change them.
--
-- An account is approved when its email is on the members list. To let someone in, add
-- their email in the Supabase Table Editor (table "members"). Removing it cuts them off
-- everywhere at once: the website, and every extension they linked.
create table if not exists members (
  email    text primary key check (email = lower(btrim(email)) and email like '_%@_%'),
  note     text,
  added_at timestamptz not null default now()
);
alter table members enable row level security;   -- no policies: not readable through the API
revoke all on members from anon, authenticated;
grant all on members to service_role;

-- Everyone with an account today is the owner (one account on 2026-12-02).
insert into members (email, note)
  select lower(btrim(email)), 'had an account when Sans went private' from auth.users where email is not null
  on conflict do nothing;

-- The email must be confirmed, so typing someone else's address into a sign-up form
-- doesn't get their access.
create or replace function is_member(uid uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from auth.users u join members m on m.email = lower(btrim(u.email))
    where u.id = uid and u.email_confirmed_at is not null)
$$;
revoke execute on function is_member(uuid) from public, anon;
grant execute on function is_member(uuid) to authenticated, service_role;

-- Maps: readable and editable by members only. Signed-out visitors (anon) get nothing.
-- (select …) makes Postgres check membership once per query, not once per row.
drop policy if exists "maps are public" on titles;
create policy "members read titles" on titles for select to authenticated
  using ((select is_member(auth.uid())));

drop policy if exists "segments are public" on segments;
create policy "members read segments" on segments for select to authenticated
  using (status <> 'rejected' and (select is_member(auth.uid())));

drop policy if exists "signed-in users add" on segments;
create policy "members add segments" on segments for insert to authenticated
  with check (auth.uid() = author and source = 'human' and (select is_member(auth.uid())));

drop policy if exists "own votes" on votes;
create policy "own votes" on votes for all to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id and (select is_member(auth.uid())));

drop policy if exists "own severity votes" on severity_votes;
create policy "own severity votes" on severity_votes for all to authenticated
  using (auth.uid() = user_id) with check (auth.uid() = user_id and (select is_member(auth.uid())));

revoke select on titles, segments from anon;

-- No public sign-ups: when this hook is switched on (Supabase dashboard → Authentication
-- → Auth Hooks → "Before User Created" → Postgres → public.hook_before_user_created),
-- an account can only be created for an email already on the members list.
create or replace function hook_before_user_created(event jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from members where email = lower(btrim(event->'user'->>'email'))) then
    return '{}'::jsonb;
  end if;
  return jsonb_build_object('error', jsonb_build_object(
    'http_code', 403,
    'message', 'Sans is invite-only for now. Ask the person who invited you to add this email address.'));
end $$;
revoke execute on function hook_before_user_created(jsonb) from public, anon, authenticated;
grant execute on function hook_before_user_created(jsonb) to supabase_auth_admin;
