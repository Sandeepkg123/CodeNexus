import { useSelector } from "react-redux";
import Terminal from "./Terminal.jsx";

/** The IDE's bottom panel: the project's terminal. Only the project id is passed, never a userId. */
export default function BottomPanel() {
  const projectId = useSelector((state) => state.project.currentProject?._id);
  if (!projectId) return null;
  return <Terminal projectId={projectId} />;
}
