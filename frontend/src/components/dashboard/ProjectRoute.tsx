import { Navigate, useParams } from "react-router-dom";
import ProjectDashboard from "./ProjectDashboard";

const PROJECT_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

interface ProjectRouteProps {
  crumbSlot: HTMLElement | null;
  menuSlot: HTMLElement | null;
}

export default function ProjectRoute({ crumbSlot, menuSlot }: ProjectRouteProps) {
  const { projectId = "" } = useParams<{ projectId: string }>();

  // the id goes into request addresses, where a crafted one like "x/../../stats" would reach another route
  if (!PROJECT_ID.test(projectId)) return <Navigate to="/" replace />;

  // the key gives each project a new page, so nothing from the last project carries over
  return <ProjectDashboard key={projectId} projectId={projectId} crumbSlot={crumbSlot} menuSlot={menuSlot} />;
}
