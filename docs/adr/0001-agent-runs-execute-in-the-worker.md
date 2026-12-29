# Agent runs execute in the worker, and the browser follows a stored event log

Streaming the model straight through the HTTP request is simpler, but a dropped connection or a restarted API would lose the run. Runs therefore execute in the worker, which stores each run event in PostgreSQL with a sequence number and announces it over Redis. The API replays from the last sequence the browser saw and then follows. The price is extra latency per event and one more process to run.
