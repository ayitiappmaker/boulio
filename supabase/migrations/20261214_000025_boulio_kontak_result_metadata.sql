-- Preserve Georgia Night (000024) and constrain every supported state/session.
alter table public.lottery_results drop constraint lottery_results_state_check;
alter table public.lottery_results add constraint lottery_results_state_check
  check (state in ('Florida', 'New York', 'Georgia', 'New Jersey', 'Tennessee', 'Texas'));

alter table public.profiles drop constraint profiles_preferred_state_check;
alter table public.profiles add constraint profiles_preferred_state_check
  check (preferred_state in ('Florida', 'New York', 'Georgia', 'New Jersey', 'Tennessee', 'Texas'));

alter table public.lottery_results drop constraint lottery_results_draw_check;
alter table public.lottery_results add constraint lottery_results_draw_check check (
  (state in ('Florida', 'New York', 'New Jersey') and draw in ('Midday', 'Evening')) or
  (state = 'Georgia' and draw in ('Midday', 'Evening', 'Night')) or
  (state = 'Tennessee' and draw in ('Morning', 'Midday', 'Evening')) or
  (state = 'Texas' and draw in ('Morning', 'Midday', 'Evening', 'Night'))
);

alter table public.lottery_results
  add column verification_status text,
  add column verified_at timestamptz,
  add column correction_version integer;

alter table public.lottery_results add constraint lottery_results_verification_check check (
  (verification_status is null and verified_at is null and correction_version is null) or
  (verification_status = 'source_matched' and verified_at is null and correction_version is null) or
  (verification_status = 'formally_verified' and verified_at is not null and correction_version is null)
);

-- Existing unique (state, game, draw, result_date) index and public SELECT policy remain.
