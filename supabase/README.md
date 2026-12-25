# Server side (Supabase)

Copies of what runs on the Supabase project, kept here for history and rollback. Changing these files does not deploy them.

- `functions/admin-reset-password` (v12): sign in by username or email, any capitals; admin account actions.
- `functions/missed-checkins-slack` (v6): 8am Slack note of yesterday's missed check-ins; quiet on any holiday or studio-closure day.
- `migrations/20261225_checkins_own_class_lock.sql`: "own class" check-ins only for assigned classes.
