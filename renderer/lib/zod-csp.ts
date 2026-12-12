import { z } from "zod";

// Disable Zod v4 JIT (`new Function`) probing in renderer contexts so strict CSP (`script-src 'self'`) emits zero violations.
z.config({ jitless: true });
