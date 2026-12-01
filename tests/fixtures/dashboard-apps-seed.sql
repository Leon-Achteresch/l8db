DROP TABLE IF EXISTS tickets, expenses, sessions;
CREATE TABLE tickets (
  id serial PRIMARY KEY,
  title text NOT NULL,
  status text NOT NULL DEFAULT 'offen',
  priority int,
  due date
);
INSERT INTO tickets (title, status, priority, due) VALUES
  ('Drucker kaputt', 'offen', 2, '2026-12-05'),
  ('VPN langsam', 'offen', 1, '2026-12-03'),
  ('Neuer Laptop', 'in Arbeit', 3, NULL);
CREATE TABLE expenses (
  id serial PRIMARY KEY,
  requester text NOT NULL,
  amount numeric(10, 2) NOT NULL,
  state text NOT NULL DEFAULT 'open'
);
INSERT INTO expenses (requester, amount, state) VALUES
  ('Anna', 120.50, 'open'),
  ('Ben', 980.00, 'open'),
  ('Cem', 45.00, 'approved');
CREATE TABLE sessions (
  id serial PRIMARY KEY,
  user_name text NOT NULL,
  last_seen date NOT NULL
);
INSERT INTO sessions (user_name, last_seen) VALUES
  ('alt', '2025-01-01'),
  ('aktiv', '2026-11-30');
