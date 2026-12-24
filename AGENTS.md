# AGENTS.md

## Git 工作流

- 项目处于开发初期，直接在 `main` 上开发，不开分支，不提 PR。
- 改完先跑 `vp check` 和 `vp test run`，没问题就直接 commit 并 push 到 `origin/main`，不用再问；有失败就先修好，不要 push。
- 只提交自己这次改动的文件，工作区里别人未提交的改动不要带上。
