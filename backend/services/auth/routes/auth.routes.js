import { Router } from "express";
import { login, logout } from "../controllers/auth.controller.js";
import { health } from "../../../shared/http.js";

const router = Router();

router.get("/", (req, res) => res.send("Hello from auth service"));
router.get("/health", health("auth"));
router.post("/login", login);
// POST only: a GET could be triggered by a link or an <img> on another site.
router.post("/logout", logout);

export default router;
