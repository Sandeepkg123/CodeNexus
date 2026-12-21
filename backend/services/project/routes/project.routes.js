import { Router } from "express";
import { health } from "../../../shared/http.js";
import {
  createProject,
  deleteProject,
  getProject,
  getProjectAccess,
  getProjects,
  getStarredProjects,
  toggleStar,
} from "../controllers/project.controller.js";

const router = Router();

// Fixed paths come before /:id, or /:id would capture them.
router.get("/health", health("project"));
router.get("/starred", getStarredProjects);

router.post("/", createProject);
router.get("/", getProjects);
router.get("/:id/access", getProjectAccess); // read-only ownership check
router.get("/:id", getProject);
router.patch("/:id", toggleStar);
router.delete("/:id", deleteProject);

export default router;
