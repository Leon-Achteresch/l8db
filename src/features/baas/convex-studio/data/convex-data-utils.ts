import type { ConvexStudioDeployment } from "../convex-studio-sections";

export const tableScope = (deployment: ConvexStudioDeployment) =>
  `${deployment.profileId}:${deployment.projectId}:${deployment.deploymentName}`;

export const dataKey = (deployment: ConvexStudioDeployment) => [
  "convex",
  deployment.profileId,
  deployment.projectId,
  deployment.deploymentName,
  "studio-data",
];

export function convexConnectionString(deployment: ConvexStudioDeployment) {
  const segments = [
    deployment.profileId,
    String(deployment.selfHosted ? 0 : deployment.projectId),
    deployment.deploymentName,
  ];
  return `convex://${segments.map(encodeURIComponent).join("/")}`;
}
