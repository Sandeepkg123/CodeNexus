import { Router } from "express";
import { health } from "../../../shared/http.js";
import {
  createFile,
  createFolder,
  createRootFolder,
  deleteFile,
  deleteProjectFiles,
  getFile,
  getTree,
  moveFile,
  updateFile,
} from "../controllers/file.controller.js";

const router = Router();

// Fixed and two-segment paths come before /:id, or /:id would capture them.
router.get("/health", health("file"));
router.post("/create-root-folder", createRootFolder);
router.post("/create-folder", createFolder);
router.post("/create-file", createFile);
router.post("/update/:id", updateFile);
router.post("/move/:id", moveFile);
router.get("/tree/:projectId", getTree);
router.delete("/project/:projectId", deleteProjectFiles);

router.get("/:id", getFile);
router.delete("/:id", deleteFile);

export default router;
