# Better Auth handles identity; organizations and roles are our own

Better Auth ships an organization plugin, but we need roles per workspace, knowledge permissions separate from query permissions, and composite foreign keys that stop a row pointing at another organization. Bending the plugin to that would spread access rules over two systems. Better Auth keeps users, sessions and passwords; everything about organizations, workspaces and permissions lives in our own tables and one access module.
