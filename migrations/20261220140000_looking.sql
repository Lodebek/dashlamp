-- "Someone is looking": when a signed-in page that is on screen last said so.
--
-- A PC that has nothing to do checks the account's change counter only every ten seconds, so that
-- the hosted database can sleep and the monthly request allowance lasts. That is too slow for a
-- person who has just opened a session on their phone and is waiting to read it. A page that is
-- visible, and that its person has touched lately, tells the server so; the server notes the time
-- here and raises the counter once, so the PC hears of it at its next look and checks the counter
-- every two seconds until this time has passed. The time only changes how often the PC looks. It
-- never makes the PC do anything.
--
-- Forward only; see the first migration for the rules every file follows.

alter table public.account_marks add column looking_until timestamptz;
