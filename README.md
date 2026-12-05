AfriPulse Hub: Backend

AfriPulse Hub connects people with blood facilities. A person finds a facility that can help (to donate or to receive blood), books a visit for up to three people, and gets notified when the booking changes. It is a connection layer, not a hospital system: it does not track units of blood. Facilities only mark what they handle, what they have, and what they need.

Stack: Node.js 18+, Express 4, PostgreSQL 13+ (the frontend is React with Vite, in a separate folder).

Setup
Install packages: npm install
Create an empty PostgreSQL database and load the schema (one file, everything included): psql "$DATABASE_URL" -f server/Schema.sql
Create a .env file in this folder (never commit it). It needs at least:
DATABASE_URL : your PostgreSQL connection string
ACCESS_TOKEN_SECRET and REFRESH_TOKEN_SECRET : two different long random strings
See config/env.js for every setting, including the port, allowed origins, mail settings and BOOKING_GRACE_DAYS.
Create the first admin (the only way an admin comes into existence): npm run create-admin
Start the server: npm run dev (or npm start)
Check it: GET /health
Scripts
Command	What it does
npm start	Runs the server
npm run dev	Runs the server and restarts it when a file changes
npm run create-admin	Creates an admin account from the terminal
npm run check-routes	Fails if any route lacks a login check (verifyJWT), if an /admin route is not limited to admins, or if a route handler is missing

Run npm run check-routes after adding or changing any route.

How it works
Accounts: regular users, facilities and admins. Facilities sign up themselves and stay hidden until an admin approves them. Admins are in their own table and can only be created with the script above.
Login: a short-lived access token (15 minutes) is sent as Authorization: Bearer <token>. A refresh token lives in an httpOnly cookie and is rotated on every use. The identity of the caller always comes from the verified token, never from the request.
Matching: a request needs a facility that handles the component and has compatible stock. A donation needs a facility that handles the component and currently needs that blood type. The rules are in config/compatibility.js.
Bookings: one row per person. People booked together share a reference such as AP-XXXXXXXX. Bookings cannot be edited. A pending booking can become completed (by the facility or an admin) or cancelled (by the booker, the facility or an admin, with a reason), and then never changes again. A pending booking whose date has passed is cancelled automatically with the note "Not completed by due date".
Deleted accounts: booking history stays, and the deleted account shows as deleted. An account with pending bookings cannot be deleted by its owner.
Notifications: one stored row per event, shown only to the people it is addressed to.
Statistics: counts of people (never amounts of blood). Each logged-in role sees its own numbers, and GET /stats/public gives the totals shown on the Home page.
Safety: every input is validated, every query is parameterized, rate limits protect login, sign-up, password reset and writes, and the database repeats the important rules with its own constraints and triggers.
Routes

Public: /health, /register/user, /register/facility, /login, /refresh, /logout, /password/forgot, /password/reset, /facilities (search, locations, match, one facility), /stats/public.

Logged in: /account, /password/change, /bookings, /notifications, /stats.

Admins only: everything under /admin (users, facilities approve and reject, bookings).

Admin actions are written to logs/adminLog.txt. Logs are not committed.

Folders
config/ settings, allowed origins, components, booking rules, compatibility rules
controllers/ what each route does
routes/ the URLs, with their checks and rate limits
middleware/ login and role checks, validation, rate limiting, logging, error handling
validation/ the input rules for each route
utils/ shared helpers (matching, notifications, statistics, expiring bookings, passwords, tokens, mail)
scripts/ createAdmin.js and checkRoutes.js
server/Schema.sql the whole database (tables, constraints, triggers and the history view)
Notes
Compatibility rules are textbook rules and still need verification by a medical professional.
Rate limits are kept in server memory, so they reset when the server restarts and apply per server.