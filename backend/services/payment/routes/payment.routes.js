import { Router } from "express";
import { health } from "../../../shared/http.js";
import { createPayment, verifyPayment } from "../controllers/payment.controller.js";

const router = Router();

router.get("/health", health("payment"));
router.post("/create", createPayment);
router.post("/verify", verifyPayment);

export default router;
