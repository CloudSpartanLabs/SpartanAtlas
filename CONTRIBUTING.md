# Contributing to SpartanAtlas

Thanks for helping. Where to go:

| You want to | Use |
|---|---|
| Report something that does not work | [Issues](https://github.com/CloudSpartanLabs/SpartanAtlas/issues/new/choose) |
| Request a feature or a new platform | [Discussions, Ideas](https://github.com/CloudSpartanLabs/SpartanAtlas/discussions/new?category=ideas) |
| Ask a question | [Discussions, Q&A](https://github.com/CloudSpartanLabs/SpartanAtlas/discussions/new?category=q-a) |
| Report a security problem | [SECURITY.md](SECURITY.md), privately |

## Data

Use only fictional or sanitized data in issues, discussions, fixtures, screenshots and logs. Never post real inventories, resource names, IP addresses, subscription or tenant IDs, or account names.

## Code changes

Pull requests are reviewed by the maintainer. Open an issue or discussion first for anything larger than a small fix. How to build and test it is in [Develop and test](docs/development.md). Before opening a pull request:

```bash
npm run setup
npm run check       # Node tests, discovery tests and the samples with PDF reports
```

Open it as a draft while you work. CI runs on Linux, macOS and Windows when you mark it ready for review.

Update the README in the same change when shipped behavior, commands or prerequisites change.

## License

SpartanAtlas is licensed under PolyForm Shield 1.0.0 (see [LICENSE](LICENSE)). By contributing, you agree that your contribution is licensed under the same terms, and that CloudSpartan Technology Services, LLC may also offer it under other licenses, such as a commercial license.
