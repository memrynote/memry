-- Delivery time cannot establish the occurrence order of pre-migration events.
ALTER TABLE paddle_grants ADD COLUMN last_event_at_us INTEGER;
