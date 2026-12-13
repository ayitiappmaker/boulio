-- Allow Georgia's third daily drawing without changing existing identities or RLS.
alter table public.lottery_results
  drop constraint lottery_results_draw_check;

alter table public.lottery_results
  add constraint lottery_results_draw_check
  check (draw in ('Midday', 'Evening') or (state = 'Georgia' and draw = 'Night'));
