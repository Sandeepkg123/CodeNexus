// Service-to-service routes. The gateway returns 404 for /internal paths, and
// every request here must carry a valid x-internal-key.
import { Router } from "express";
import { requireInternalKey } from "../../../shared/internal.js";
import { touchProject } from "../controllers/project.controller.js";

const router = Router();

router.use(requireInternalKey);
// The file service calls this after a file is created, saved or deleted (at
// most once per 30 s per project), so the dashboard sorts by real activity.
router.post("/projects/:id/touch", touchProject);

export default router;
