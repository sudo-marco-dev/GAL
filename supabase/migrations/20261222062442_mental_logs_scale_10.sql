-- PRISM: Match DevelopmentPage's 1..10 mental check-in scale
ALTER TABLE public.mental_logs DROP CONSTRAINT IF EXISTS mental_logs_energy_check;
ALTER TABLE public.mental_logs DROP CONSTRAINT IF EXISTS mental_logs_sleep_check;
ALTER TABLE public.mental_logs DROP CONSTRAINT IF EXISTS mental_logs_stress_check;
ALTER TABLE public.mental_logs DROP CONSTRAINT IF EXISTS mental_logs_mood_check;

ALTER TABLE public.mental_logs
  ADD CONSTRAINT mental_logs_energy_check CHECK (energy BETWEEN 1 AND 10),
  ADD CONSTRAINT mental_logs_sleep_check CHECK (sleep BETWEEN 1 AND 10),
  ADD CONSTRAINT mental_logs_stress_check CHECK (stress BETWEEN 1 AND 10),
  ADD CONSTRAINT mental_logs_mood_check CHECK (mood BETWEEN 1 AND 10);
