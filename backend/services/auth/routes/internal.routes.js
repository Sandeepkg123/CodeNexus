// Service-to-service routes. The gateway returns 404 for /internal paths, and
// every request here must carry a valid x-internal-key.
import { Router } from "express";
import { requireInternalKey } from "../../../shared/internal.js";
import { addCredits, deductCredits } from "../controllers/credits.controller.js";

const router = Router();

router.use(requireInternalKey);
router.post("/credits/deduct", deductCredits);
router.post("/credits/add", addCredits);

export default router;
