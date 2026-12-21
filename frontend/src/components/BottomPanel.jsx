import { memo } from "react";
import { useSelector } from "react-redux";
import Terminal from "./Terminal.jsx";

/**
 * The IDE's bottom panel: the project's terminal. Only the project id is passed, never a userId.
 * syncKey changes whenever the project's files change, so the shell's copy is refreshed; changedIds
 * (optional) limits that sync to the files a save changed. onFilesChanged(ids) is called when a shell
 * edit was saved back to the project, so open tabs can reload.
 */
function BottomPanel({ syncKey = 0, changedIds, onFilesChanged }) {
  const projectId = useSelector((state) => state.project.currentProject?._id);
  if (!projectId) return null;
  return <Terminal projectId={projectId} syncKey={syncKey} changedIds={changedIds} onFilesChanged={onFilesChanged} />;
}

export default memo(BottomPanel);
