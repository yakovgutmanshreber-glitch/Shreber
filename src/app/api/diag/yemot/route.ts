import { handler } from "@/lib/api";
import { listExtensions } from "@/lib/yemot/client";

// GET /api/diag/yemot (admin) — read-only list of the phone line's extensions.
export const GET = handler(async () => ({ extensions: await listExtensions() }), { admin: true });
