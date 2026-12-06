/// <reference lib="webworker" />
// A thread of the C7 pool worker: it tests the view tags of pool records while the wallet's notes are looked for in
// older pool history. It holds only the incoming view key the pool worker sends it.
import '@neuraiproject/neurai-privacy/view-tag-worker';
