#!/usr/bin/env bash
# Real databases for the store tests, in Docker: PostgreSQL, MySQL and MongoDB (a replica set, for transactions).
#   bash tests/databases.sh start   starts them, waits until they answer and prints the variables the tests read
#   bash tests/databases.sh stop    removes them and their data
# CI runs the same: bash tests/databases.sh start >> "$GITHUB_ENV"
set -euo pipefail
PG=cluub-test-postgres MY=cluub-test-mysql MO=cluub-test-mongo
PASS=cluub-test # these databases hold test data only and listen on this machine only

stop() { docker rm -f -v "$PG" "$MY" "$MO" >/dev/null 2>&1 || true; }
# wait_for NAME COMMAND...: until the command works inside the container, for at most 90 seconds.
wait_for() {
  local name=$1; shift
  for _ in $(seq 1 90); do docker exec "$name" "$@" >/dev/null 2>&1 && return; sleep 1; done
  echo "$name did not start:" >&2; docker logs --tail 40 "$name" >&2; exit 1
}

case "${1:-}" in
  stop) stop ;;
  start)
    stop
    docker run -d --name "$PG" -p 127.0.0.1:55432:5432 --tmpfs /var/lib/postgresql \
      -e POSTGRES_USER=cluub -e POSTGRES_PASSWORD=$PASS -e POSTGRES_DB=cluub postgres:18-alpine >/dev/null
    docker run -d --name "$MY" -p 127.0.0.1:53306:3306 --tmpfs /var/lib/mysql \
      -e MYSQL_ROOT_PASSWORD=$PASS -e MYSQL_USER=cluub -e MYSQL_PASSWORD=$PASS -e MYSQL_DATABASE=cluub mysql:8.4 >/dev/null
    # A replica set with sign-in needs a key file. The port is the same inside and outside: the set tells clients its address.
    docker run -d --name "$MO" -p 127.0.0.1:57017:57017 --tmpfs /data/db \
      -e MONGO_INITDB_ROOT_USERNAME=root -e MONGO_INITDB_ROOT_PASSWORD=$PASS --entrypoint bash mongo:7 -c \
      'head -c 90 /dev/urandom | base64 > /tmp/key && chmod 400 /tmp/key && chown mongodb /tmp/key && exec docker-entrypoint.sh mongod --port 57017 --bind_ip_all --replSet rs0 --keyFile /tmp/key' >/dev/null
    # Over TCP: the images first start a private server to create the user, which answers on the socket only.
    wait_for "$PG" pg_isready -h 127.0.0.1 -U cluub
    wait_for "$MY" mysql -h 127.0.0.1 -ucluub -p$PASS cluub -e 'select 1'
    wait_for "$MO" mongosh --quiet --port 57017 -u root -p $PASS --eval \
      'try { rs.status() } catch (e) { rs.initiate({ _id: "rs0", members: [{ _id: 0, host: "localhost:57017" }] }) } if (!db.hello().isWritablePrimary) quit(1)'
    # Not "localhost": that may try IPv6 first, where nothing listens, and a port this high can then even reach itself.
    echo "CLUUB_TEST_POSTGRES_URL=postgres://cluub:$PASS@127.0.0.1:55432/cluub"
    echo "CLUUB_TEST_MYSQL_URL=mysql://cluub:$PASS@127.0.0.1:53306/cluub"
    echo "CLUUB_TEST_MONGO_URL=mongodb://root:$PASS@localhost:57017/cluub?authSource=admin&replicaSet=rs0"
    ;;
  *) echo "usage: bash tests/databases.sh start|stop" >&2; exit 2 ;;
esac
