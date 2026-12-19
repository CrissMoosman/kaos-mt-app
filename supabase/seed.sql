-- Local development data: the gym and its main room. The first person to sign
-- in claims admin (allow_bootstrap), then pairs the TV from the coach page.
insert into public.organizations (id, name, slug, settings)
values ('00000000-0000-4000-8000-000000000001', 'KAOSMT', 'kaosmt', '{"allow_bootstrap": true}')
on conflict (id) do nothing;

insert into public.rooms (id, organization_id, name)
values ('00000000-0000-4000-8000-000000000101', '00000000-0000-4000-8000-000000000001', 'Main floor')
on conflict (id) do nothing;

-- Starter exercise library: the moves from "Muay Thai Conditioning 001".
-- The bodyweight versions are placeholders for KAOSMT's coaches to review.
insert into public.exercises (organization_id, name, category, equipment)
select '00000000-0000-4000-8000-000000000001', x.name, x.category, x.equipment
from (values
  ('Kettlebell American Swings', 'Kettlebell', array['Kettlebell']),
  ('Kettlebell Halos', 'Kettlebell', array['Kettlebell']),
  ('Kettlebell Side Swings', 'Kettlebell', array['Kettlebell']),
  ('Kettlebell High Pull', 'Kettlebell', array['Kettlebell']),
  ('Alternating Kettlebell Snatch', 'Kettlebell', array['Kettlebell']),
  ('Punching Jacks', 'Cardio', array[]::text[]),
  ('Boxing Pyramid', 'Cardio', array[]::text[]),
  ('Alternating Knees', 'Muay Thai', array[]::text[]),
  ('Alternating Check (Elbow to Knee)', 'Muay Thai', array[]::text[]),
  ('Alternating Teeps', 'Muay Thai', array[]::text[]),
  ('Burpees', 'Cardio', array[]::text[])
) as x(name, category, equipment)
on conflict do nothing;

insert into public.exercise_alternatives (exercise_id, organization_id, name)
select e.id, e.organization_id, a.alt
from public.exercises e
join (values
  ('Kettlebell American Swings', 'Squat Jumps'),
  ('Kettlebell Halos', 'Arm Circles'),
  ('Kettlebell Side Swings', 'Lateral Lunges'),
  ('Kettlebell High Pull', 'Squat to Overhead Reach'),
  ('Alternating Kettlebell Snatch', 'Alternating Jump Lunges')
) as a(name, alt) on a.name = e.name
where e.organization_id = '00000000-0000-4000-8000-000000000001'
on conflict do nothing;
