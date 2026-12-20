import { Router } from "express";
import { health } from "../../../shared/http.js";
import { chat } from "../controllers/ai.controller.js";

const router = Router();

router.get("/health", health("ai"));
router.post("/chat", chat);

export default router;
