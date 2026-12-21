import { Router } from "express";
import { login, logout } from "../controllers/auth.controller.js";
import { health } from "../../../shared/http.js";

const router = Router();

router.get("/", (req, res) => res.send("Hello from auth service"));
router.get("/health", health("auth"));
router.post("/login", login);
router.post("/logout", logout);
// GET is kept for the current frontend. POST is preferred: a GET can be
// triggered by a link or an <img> on another page.
router.get("/logout", logout);

export default router;
