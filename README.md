# Roomote (kongyo2 fork)

Unofficial, modified personal fork of
[RooCodeInc/Roomote](https://github.com/RooCodeInc/Roomote), not affiliated with
or endorsed by Roo Code, Inc.

Roomote runs coding agents on your own server. They take a task from chat, an
issue tracker or the web, work in an isolated sandbox, and open a pull request.

## Run

Install on a new server:

```sh
curl -fsSL https://kongyo2.github.io/Roomote/install.sh | sudo bash -s -- --domain roomote.example.com
```

Move a server from upstream Roomote. Data, secrets and domain stay in place. With
`--check` the script only shows what would change; without it, it asks, takes a
backup and switches:

```sh
curl -fsSL https://kongyo2.github.io/Roomote/migrate.sh | sudo bash -s -- --check
```

Update with `sudo roomote upgrade`. It takes a backup first, which keeps Roomote
offline and stops running tasks. [SELF_HOSTING.md](SELF_HOSTING.md) covers
rollback, backups, DNS and providers.

## Develop

Needs Docker and a public HTTPS URL that reaches local port 13000:

```sh
mise install && pnpm install
printf 'R_PUBLIC_URL=https://your-public-domain.example\n' >> .env.local
pnpm dev
```

[AGENTS.md](AGENTS.md) has the checks and the rules for changes.

## License

[Apache License 2.0](LICENSE), with attribution in [NOTICE](NOTICE). The license
does not cover the Roomote name or logo; see [TRADEMARKS.md](TRADEMARKS.md).
