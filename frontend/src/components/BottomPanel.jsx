import { memo } from "react";
import { useSelector } from "react-redux";
import Terminal from "./Terminal.jsx";

/**
 * The IDE's bottom panel: the project's terminal. Only the project id is passed, never a userId.
 * syncKey changes whenever the project's files change, so the shell's copy is refreshed.
 */
function BottomPanel({ syncKey = 0 }) {
  const projectId = useSelector((state) => state.project.currentProject?._id);
  if (!projectId) return null;
  return <Terminal projectId={projectId} syncKey={syncKey} />;
}

export default memo(BottomPanel);
