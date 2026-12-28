import { useEffect, useRef, useState } from "react";
import { useNavigate } from "react-router-dom";
import { API_BASE, apiFetch } from "../config";
import { renameSaved } from "../homeView";
import type { GraphData } from "../types/graph";
import { useSafeAuth } from "./useSafeAuth";

interface Project {
  id: string;
  title: string;
  status: string;
  created_at: string;
}

export function useProject(
  projectId: string | undefined,
  setError: (error: string | null) => void,
  // keep the same function between renders, or the graph is fetched in a loop
  onOpen: () => void,
) {
  const { userId, isLoaded } = useSafeAuth();
  const navigate = useNavigate();
  const [currentProject, setCurrentProject] = useState<Project | null>(null);
  const [projectGraph, setProjectGraph] = useState<GraphData | null>(null);
  // starts true, so a failure can't show before the first reply
  const [graphLoading, setGraphLoading] = useState(true);

  // a reply that arrives after the person moved to another project must not write the old one back
  const openProjectId = useRef(projectId);
  useEffect(() => {
    openProjectId.current = projectId;
  }, [projectId]);

  // fetch single project info for title
  useEffect(() => {
    if (!isLoaded || !projectId) return;
    apiFetch(`${API_BASE}/projects/list`, undefined, userId)
      .then((res) => res.json())
      .then((data) => {
        const p = data.find((x: Project) => x.id === projectId);
        if (p) {
          setCurrentProject(p);
        } else {
          navigate("/");
        }
      })
      .catch((err) => console.error("failed to fetch project:", err));
  }, [userId, isLoaded, navigate, projectId]);

  // when the project changes, reset the page and fetch the graph
  useEffect(() => {
    if (!isLoaded) return;
    onOpen();
    if (!projectId) {
      // biome-ignore lint/nursery/useReactCompiler: leaving a project has to clear its graph
      setProjectGraph(null);
      setGraphLoading(false);
      return;
    }
    setGraphLoading(true);
    apiFetch(`${API_BASE}/project/${projectId}/graph`, undefined, userId)
      .then((res) => {
        if (!res.ok) throw new Error(`http error! status: ${res.status}`);
        return res.json();
      })
      .then((data) => {
        setProjectGraph(data);
        setGraphLoading(false);
      })
      .catch((err) => {
        console.error("failed to fetch graph:", err);
        setProjectGraph(null);
        setGraphLoading(false);
      });
  }, [projectId, userId, isLoaded, onOpen]);

  const renameProject = async (newTitle: string) => {
    if (!currentProject || !newTitle.trim() || newTitle === currentProject.title) return;
    setError(null);
    // shown at once, so the old name doesn't come back while the save is on its way
    setCurrentProject({ ...currentProject, title: newTitle });

    try {
      const res = await apiFetch(
        `${API_BASE}/project/${currentProject.id}/title`,
        {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ title: newTitle }),
        },
        userId,
      );
      if (!res.ok) throw new Error(`rename failed: ${res.status}`);
      renameSaved(currentProject.id, newTitle);
    } catch (err) {
      console.error("project rename failed:", err);
      if (openProjectId.current !== currentProject.id) return;
      setCurrentProject(currentProject);
      setError("Couldn't rename the project. Try again in a moment.");
    }
  };

  return { currentProject, projectGraph, graphLoading, renameProject };
}
