Install opentelemetry
https://uptrace.dev/opentelemetry/collector.html#linux

# PMM

## Server
- Edit pg_hba.conf and add below line
    `local   all             pmm                                md5`
    https://docs.percona.com/percona-monitoring-and-management/3/install-pmm/install-pmm-client/connect-database/postgresql.html#create-a-database-account-for-pmm
- Restart postgres
- CREATE USER pmm WITH SUPERUSER ENCRYPTED PASSWORD 'strong_password';


## Client
- Update env for ppm server username and password
- Run client `docker compose -f docker-compose-ppm.yaml up -d`
- RUN command `docker compose exec -it pmm-client pmm-admin config --server-url=https://admin:<password>@<server_ip>:8443 --server-insecure-tls`
- Run command to register cleint with server `docker compose exec -it pmm-client pmm pmm-admin add postgresql -service-name=kiran_postgres --username=pmm --password=<password>  postgres timescaledb:5432 --server-url=https://admin:<password>@<server_ip>:443 --server-insecure-tls `
-- Run command to check status `docker compose exec -it pmm-client pmm-admin status`
