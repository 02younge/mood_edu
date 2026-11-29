begin;
grant execute on function public.mw_valid_graduate_photos(uuid,jsonb) to service_role;
grant insert on public.mw_edu_profile_submissions to service_role;
create function public.mw_reserve_guest_profile(fingerprint text)
returns boolean language plpgsql security definer set search_path='' as $$
begin
  if fingerprint !~ '^[0-9a-f]{64}$' then return false; end if;
  perform pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(fingerprint,0));
  if (select count(*) from public.mw_request_limits l
      where l.fingerprint=mw_reserve_guest_profile.fingerprint and l.created_at>now()-interval '15 minutes')>=5 then
    return false;
  end if;
  delete from public.mw_request_limits where created_at<now()-interval '1 day';
  insert into public.mw_request_limits(fingerprint) values (fingerprint);
  return true;
end;
$$;
revoke all on function public.mw_reserve_guest_profile(text) from public,anon,authenticated;
grant execute on function public.mw_reserve_guest_profile(text) to service_role;
commit;
