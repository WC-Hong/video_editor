# Git Commit Standard

When writing Git commit messages, clarity and conciseness are key.

## Commit Message Format

A message is generally divided into three parts: Subject, Body (optional), and Footer (optional).

### Subject

- A short, single-line description, limited to 50 characters.
- Use the imperative mood (e.g., Add, Fix, Update).
- Capitalize the first letter and do not end with a period.

### Body (Optional)

- Explain the details of the changes.
- Why is this change being made? How was it implemented?
- Limit each line to 72 characters.

### Footer (Optional)

Used for linking issue numbers or special notes (e.g., Closes #123 or BREAKING CHANGE: xxx).

> **Example Format**
>
> ```
> feat: Add user authentication functionality
>
> Added login and signup pages. Integrated with backend API to enable JWT-based authentication.
> This change ensures only authenticated users can access private routes.
>
> Closes #45
> ```

## Common Types

You can add a type prefix to the subject to quickly explain the nature of the change

| Type	|Description |
| --- | --- |
| feat	| A new feature or requirement |
| fix	| A bug fix |
| docs	| Documentation changes only |
| style	| Changes that do not affect logic (white-space, formatting, etc.) |
| refactor	| Code changes that neither fix a bug nor add a feature |
| test	| Adding missing tests or correcting existing tests |
| chore	| Changes to the build process or auxiliary tools |

### Practical Tips

1. Maintain Consistency Teams should establish a unified standard, such as Conventional Commits.
2. use Verbs to Emphasize Action
  - Correct: Fix, Add, Remove, Refactor.
  - Avoid: Fixed, Added, Removing.
3. Describe the Purpose Beyond describing what was done, explain why it was done or what problem it solves.