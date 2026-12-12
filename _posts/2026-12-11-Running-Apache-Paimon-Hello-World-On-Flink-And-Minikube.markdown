---
layout: post
title: "Running an Apache Paimon Hello World App on Flink 1.20 and Minikube"
description: "An end-to-end hands-on guide to starting a local Minikube Flink Kubernetes Operator cluster, building and deploying a Flink 1.20 + Apache Paimon 2.1.1 streaming lakehouse app with a shared PVC, querying snapshots and time travel via Flink SQL, and inspecting everything with k9s and the Flink Web UI."
date: 2026-12-11 20:15:00 -0800
categories: [flink, kubernetes]
tags: [flink, paimon, kubernetes, minikube, flink-kubernetes-operator, lakehouse, k9s, sql]
---

# Running an Apache Paimon Hello World App on Flink 1.20 and Minikube

This post documents the complete end-to-end workflow for bringing up a local **Minikube** cluster with the **Flink Kubernetes Operator**, building a self-contained **Flink 1.20 + Apache Paimon 2.1.1** streaming lakehouse application, deploying it with persistent storage, querying live snapshots with SQL, and monitoring the cluster using `k9s` and the Flink Web UI.

Along the way, it also captures several real-world gotchas that are easy to hit on local Kubernetes (missing Hadoop classes for Paimon, PVC ownership for Flink's `uid 9999`, BLOB port `6124` conflicts in Flink SQL Client, and JVM memory limits).

---

## Architecture Overview

Because a Kubernetes `FlinkDeployment` runs the **JobManager** and **TaskManager** in separate pods, a filesystem-backed Apache Paimon warehouse (`file:///...`) cannot live on ephemeral container storage—both pods must see the exact same directory. On Minikube's single-node cluster, mounting a shared `PersistentVolumeClaim` (`ReadWriteOnce`) into both pods solves this cleanly and keeps snapshots persisted for ad-hoc SQL queries.

<div class="architecture-diagram" role="region" aria-label="Architecture of Apache Paimon Hello World running on Flink 1.20 inside Minikube with a shared PersistentVolumeClaim, Flink Web UI, and SQL query pod" tabindex="0" markdown="1">

```mermaid
flowchart TB
    User([Developer]) -->|"kubectl apply"| Operator["Flink Kubernetes Operator (v1.12.1)"]
    User -->|"port-forward :8081"| RestSvc["Service: paimon-hello-world-rest"]
    User -->|"k9s / kubectl"| K8sAPI["Minikube Kubernetes API"]

    subgraph Minikube["Minikube Cluster (default namespace)"]
        Operator -->|"Reconciles FlinkDeployment"| JM["JobManager Pod\n(paimon-hello-world)"]
        Operator -->|"Manages"| TM["TaskManager Pod\n(2 Task Slots)"]
        RestSvc --> JM
        JM <-->|"Coordinates job & 10s checkpoints"| TM

        PVC[("PVC: paimon-warehouse-pvc\n/opt/flink/paimon-warehouse\nParquet + Snapshots + Checkpoints")]
        JM <-->|"Catalog metadata & checkpoints"| PVC
        TM <-->|"Writes Parquet & commits snapshots"| PVC

        SQLPod["Ephemeral Flink SQL Pod\n(-Xmx512m, local mode)"] -.->|"Reads latest table,\n$snapshots & time travel"| PVC
    end

    classDef operator fill:#ffedd5,stroke:#ea580c,color:#7c2d12
    classDef flink fill:#dcfce7,stroke:#16a34a,color:#14532d
    classDef storage fill:#dbeafe,stroke:#2563eb,color:#1e3a8a
    classDef sql fill:#f3e8ff,stroke:#9333ea,color:#581c87

    class Operator operator
    class JM,TM,RestSvc flink
    class PVC storage
    class SQLPod sql
```

</div>

---

## Step 1: Check What You Have Locally

Before starting anything, check your Kubernetes context, Minikube status, Docker containers/images, and any existing Flink setups:

```bash
# Check Kubernetes context and Minikube status
kubectl config get-contexts
minikube status

# Check Docker containers and existing Flink images
docker ps -a
docker images | grep -iE "REPOSITORY|flink"
```

On this machine:
- `kubectl` is already pointed at `minikube`, which was stopped (`host`, `kubelet`, and `apiserver` all `Stopped`).
- Standalone Flink `1.19.0` installs exist locally (`/home/yash/flink-1.19.0` and `/opt/flink`), and `flink:1.20.3-scala_2.12-java17` is already cached in Docker.
- Previous `FlinkDeployment` manifests exist under `/home/yash/Learn/Kubernetes/Tutorial-1/` and `/home/yash/IdeaProjects/flink-app/`.

---

## Step 2: Start Minikube and Inspect the Flink Kubernetes Operator

Start the Minikube cluster:

```bash
minikube start
```

Once Minikube is up, verify that `cert-manager`, `flink-kubernetes-operator`, the `flink` ServiceAccount, and the default StorageClass are ready:

```bash
# Verify cluster components and operator
kubectl get pods -n cert-manager
kubectl get pods -l app.kubernetes.io/name=flink-kubernetes-operator -n default
helm list -A

# Verify ServiceAccount, StorageClass, and existing FlinkDeployments
kubectl get sa -n default
kubectl get sc
kubectl get flinkdeployment -A
```

Everything required was already in place:
- **Flink Kubernetes Operator:** `flink-kubernetes-operator-1.12.1` (`2/2 Running` in `default`)
- **Cert Manager:** `cert-manager`, `cert-manager-cainjector`, and `cert-manager-webhook` (`1/1 Running`)
- **ServiceAccount:** `flink` (in `default` namespace)
- **Default StorageClass:** `standard` (`k8s.io/minikube-hostpath`)

> **Tip:** Give `cert-manager-webhook` ~30–60 seconds after a fresh `minikube start` to reach `1/1 Running` before applying new `FlinkDeployment` resources, since the operator's admission webhooks rely on it.

---

## Step 3: Build the Flink 1.20 + Apache Paimon 2.1.1 Hello World App

Create a dedicated project directory:

```bash
mkdir -p /home/yash/Learn/Kubernetes/paimon-hello-world/lib
mkdir -p /home/yash/Learn/Kubernetes/paimon-hello-world/src/main/java/example/paimon
cd /home/yash/Learn/Kubernetes/paimon-hello-world
```

### 3.1 Download the Paimon Connector and Shaded Hadoop JARs

Download the bundled Flink 1.20 Paimon connector (`2.1.1`) and `flink-shaded-hadoop-2-uber`:

```bash
curl -fL "https://repo1.maven.org/maven2/org/apache/paimon/paimon-flink-1.20/2.1.1/paimon-flink-1.20-2.1.1.jar" \
  -o lib/paimon-flink-1.20-2.1.1.jar

curl -fL "https://repo1.maven.org/maven2/org/apache/flink/flink-shaded-hadoop-2-uber/2.8.3-10.0/flink-shaded-hadoop-2-uber-2.8.3-10.0.jar" \
  -o lib/flink-shaded-hadoop-2-uber-2.8.3-10.0.jar
```

> **Gotcha #1 — Why Hadoop is needed even for `file://`:** Even when using Paimon's local filesystem warehouse (`file:///...`), Paimon's Flink sink initialization references `org.apache.hadoop.conf.Configuration`. Without `flink-shaded-hadoop-2-uber` in `/opt/flink/lib/`, job planning fails immediately with `ClassNotFoundException: org.apache.hadoop.conf.Configuration`.

### 3.2 Maven Configuration (`pom.xml`)

Because Flink runtime libraries and the Paimon connector are placed directly in `/opt/flink/lib/` inside the Docker image, all dependencies are marked `provided`, keeping the job JAR tiny (~5 KB):

```xml
<project xmlns="http://maven.apache.org/POM/4.0.0"
         xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
         xsi:schemaLocation="http://maven.apache.org/POM/4.0.0 http://maven.apache.org/xsd/maven-4.0.0.xsd">
    <modelVersion>4.0.0</modelVersion>

    <groupId>example.paimon</groupId>
    <artifactId>paimon-hello-world</artifactId>
    <version>1.0</version>

    <properties>
        <project.build.sourceEncoding>UTF-8</project.build.sourceEncoding>
        <maven.compiler.release>17</maven.compiler.release>
        <flink.version>1.20.3</flink.version>
    </properties>

    <dependencies>
        <dependency>
            <groupId>org.apache.flink</groupId>
            <artifactId>flink-table-api-java-bridge</artifactId>
            <version>${flink.version}</version>
            <scope>provided</scope>
        </dependency>
        <dependency>
            <groupId>org.apache.flink</groupId>
            <artifactId>flink-table-runtime</artifactId>
            <version>${flink.version}</version>
            <scope>provided</scope>
        </dependency>
        <dependency>
            <groupId>org.slf4j</groupId>
            <artifactId>slf4j-api</artifactId>
            <version>1.7.36</version>
            <scope>provided</scope>
        </dependency>
    </dependencies>

    <build>
        <finalName>paimon-hello-world</finalName>
        <plugins>
            <plugin>
                <groupId>org.apache.maven.plugins</groupId>
                <artifactId>maven-compiler-plugin</artifactId>
                <version>3.13.0</version>
            </plugin>
            <plugin>
                <groupId>org.apache.maven.plugins</groupId>
                <artifactId>maven-jar-plugin</artifactId>
                <version>3.4.2</version>
                <configuration>
                    <archive>
                        <manifest>
                            <mainClass>example.paimon.PaimonHelloWorldJob</mainClass>
                        </manifest>
                    </archive>
                </configuration>
            </plugin>
        </plugins>
    </build>
</project>
```

### 3.3 Flink + Paimon Application (`src/main/java/example/paimon/PaimonHelloWorldJob.java`)

In Flink **Application Mode** managed by the Flink Kubernetes Operator, running **one** continuous streaming job per `FlinkDeployment` keeps operator reconciliation clean (`JOB STATUS: RUNNING`, `LIFECYCLE STATE: STABLE`). The class also supports a `--batch-only` flag for fast local Docker smoke tests:

```java
package example.paimon;

import org.apache.flink.configuration.Configuration;
import org.apache.flink.table.api.EnvironmentSettings;
import org.apache.flink.table.api.TableEnvironment;
import org.apache.flink.table.api.TableResult;
import org.apache.flink.types.Row;
import org.apache.flink.util.CloseableIterator;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;

public class PaimonHelloWorldJob {
    private static final Logger LOG = LoggerFactory.getLogger(PaimonHelloWorldJob.class);

    public static void main(String[] args) throws Exception {
        String warehouse = args.length > 0 ? args[0] : "file:///opt/flink/paimon-warehouse";
        boolean batchOnly = args.length > 1 && "--batch-only".equalsIgnoreCase(args[1]);

        if (batchOnly) {
            runBatchSmokeTest(warehouse);
            return;
        }

        LOG.info("Starting Apache Paimon Hello World Streaming Job (warehouse={})", warehouse);

        Configuration conf = new Configuration();
        conf.setString("pipeline.name", "Paimon Hello World - Streaming Lakehouse");
        conf.setString("execution.checkpointing.interval", "10 s");
        EnvironmentSettings settings = EnvironmentSettings.newInstance()
                .inStreamingMode()
                .withConfiguration(conf)
                .build();
        TableEnvironment tEnv = TableEnvironment.create(settings);

        tEnv.executeSql(
                "CREATE CATALOG paimon_cat WITH ("
                        + "  'type' = 'paimon',"
                        + "  'warehouse' = '" + warehouse + "'"
                        + ")"
        );
        tEnv.executeSql("USE CATALOG paimon_cat");
        tEnv.executeSql("CREATE DATABASE IF NOT EXISTS hello_db");
        tEnv.executeSql("USE hello_db");

        tEnv.executeSql(
                "CREATE TABLE IF NOT EXISTS greetings ("
                        + "  greeting_id INT,"
                        + "  message STRING,"
                        + "  event_count BIGINT,"
                        + "  last_seen TIMESTAMP(3),"
                        + "  PRIMARY KEY (greeting_id) NOT ENFORCED"
                        + ") WITH ("
                        + "  'bucket' = '2'"
                        + ")"
        );

        tEnv.executeSql(
                "CREATE TEMPORARY TABLE greeting_events ("
                        + "  greeting_id INT,"
                        + "  event_time AS CURRENT_TIMESTAMP"
                        + ") WITH ("
                        + "  'connector' = 'datagen',"
                        + "  'rows-per-second' = '5',"
                        + "  'fields.greeting_id.kind' = 'random',"
                        + "  'fields.greeting_id.min' = '1',"
                        + "  'fields.greeting_id.max' = '5'"
                        + ")"
        );

        LOG.info("Submitting streaming upsert job into paimon_cat.hello_db.greetings...");
        TableResult result = tEnv.executeSql(
                "INSERT INTO greetings "
                        + "SELECT "
                        + "  greeting_id, "
                        + "  CASE greeting_id "
                        + "    WHEN 1 THEN 'Hello, Apache Paimon!' "
                        + "    WHEN 2 THEN 'Streaming Lakehouse on Flink 1.20' "
                        + "    WHEN 3 THEN 'ACID Upserts on Minikube PVC' "
                        + "    WHEN 4 THEN 'Snapshots & Time Travel Ready' "
                        + "    ELSE 'Powered by Flink K8s Operator' "
                        + "  END AS message, "
                        + "  COUNT(*) AS event_count, "
                        + "  MAX(event_time) AS last_seen "
                        + "FROM greeting_events "
                        + "GROUP BY greeting_id"
        );
        result.await();
    }

    private static void runBatchSmokeTest(String warehouse) throws Exception {
        TableEnvironment batchEnv = TableEnvironment.create(EnvironmentSettings.inBatchMode());
        batchEnv.executeSql(
                "CREATE CATALOG paimon_cat WITH ("
                        + "  'type' = 'paimon',"
                        + "  'warehouse' = '" + warehouse + "'"
                        + ")"
        );
        batchEnv.executeSql("USE CATALOG paimon_cat");
        batchEnv.executeSql("CREATE DATABASE IF NOT EXISTS hello_db");
        batchEnv.executeSql("USE hello_db");
        batchEnv.executeSql("DROP TABLE IF EXISTS greetings");
        batchEnv.executeSql(
                "CREATE TABLE greetings ("
                        + "  greeting_id INT,"
                        + "  message STRING,"
                        + "  event_count BIGINT,"
                        + "  PRIMARY KEY (greeting_id) NOT ENFORCED"
                        + ") WITH ("
                        + "  'bucket' = '2'"
                        + ")"
        );
        batchEnv.executeSql(
                "INSERT INTO greetings VALUES "
                        + "(1, 'Hello, Apache Paimon!', 1), "
                        + "(2, 'Streaming Lakehouse on Flink 1.20', 1)"
        ).await();
        batchEnv.executeSql(
                "INSERT INTO greetings VALUES "
                        + "(1, 'Hello, Apache Paimon! (Upserted)', 2)"
        ).await();
        try (CloseableIterator<Row> it =
                     batchEnv.executeSql("SELECT * FROM greetings ORDER BY greeting_id").collect()) {
            while (it.hasNext()) {
                System.out.println("ROW: " + it.next());
            }
        }
    }
}
```

### 3.4 Helper SQL File (`query-paimon.sql`) and `Dockerfile`

Save a reusable SQL script to query the latest table, snapshot metadata, and Snapshot 1 via time travel:

```sql
SET 'execution.target' = 'local';
SET 'execution.runtime-mode' = 'batch';
SET 'sql-client.execution.result-mode' = 'tableau';
SET 'parallelism.default' = '1';
SET 'blob.server.port' = '0';
SET 'rest.port' = '0';

CREATE CATALOG paimon_cat WITH (
  'type' = 'paimon',
  'warehouse' = 'file:///opt/flink/paimon-warehouse'
);
USE CATALOG paimon_cat;
USE hello_db;

-- 1. Latest merged Primary-Key Paimon table
SELECT greeting_id, message, event_count, last_seen
FROM greetings
ORDER BY greeting_id;

-- 2. Paimon ACID snapshot history
SELECT snapshot_id, schema_id, commit_kind, total_record_count, delta_record_count
FROM greetings$snapshots
ORDER BY snapshot_id;

-- 3. Time-travel query back to Snapshot 1
SELECT greeting_id, message, event_count
FROM greetings /*+ OPTIONS('scan.snapshot-id'='1') */
ORDER BY greeting_id;
```

Package everything into `Dockerfile`:

```dockerfile
FROM flink:1.20.3-scala_2.12-java17

COPY lib/paimon-flink-1.20-2.1.1.jar /opt/flink/lib/paimon-flink-1.20-2.1.1.jar
COPY lib/flink-shaded-hadoop-2-uber-2.8.3-10.0.jar /opt/flink/lib/flink-shaded-hadoop-2-uber-2.8.3-10.0.jar
COPY target/paimon-hello-world.jar /opt/flink/usrlib/paimon-hello-world.jar
COPY query-paimon.sql /opt/flink/usrlib/query-paimon.sql
```

### 3.5 Compile, Build Image, and Smoke Test Locally

```bash
mvn -q package
docker build -t paimon-hello-world:1.0 .

# Quick 4-second local batch smoke test before deploying to Minikube
docker run --rm --entrypoint java paimon-hello-world:1.0 \
  --add-opens=java.base/java.lang=ALL-UNNAMED \
  --add-opens=java.base/java.util=ALL-UNNAMED \
  --add-opens=java.base/java.nio=ALL-UNNAMED \
  -cp "/opt/flink/lib/*:/opt/flink/usrlib/*" \
  example.paimon.PaimonHelloWorldJob file:///tmp/test-paimon --batch-only
```

> **Note:** Flink's normal Docker entrypoint automatically passes Java 17 `--add-opens` flags, so you only need to add them manually when overriding `--entrypoint java`.

---

## Step 4: Deploy to Minikube with a Shared PVC

Create `paimon-deployment.yaml` containing both the `PersistentVolumeClaim` and the `FlinkDeployment`:

```yaml
apiVersion: v1
kind: PersistentVolumeClaim
metadata:
  name: paimon-warehouse-pvc
  namespace: default
spec:
  accessModes:
    - ReadWriteOnce
  resources:
    requests:
      storage: 1Gi
---
apiVersion: flink.apache.org/v1beta1
kind: FlinkDeployment
metadata:
  name: paimon-hello-world
  namespace: default
spec:
  image: paimon-hello-world:1.0
  imagePullPolicy: IfNotPresent
  flinkVersion: v1_20
  serviceAccount: flink
  flinkConfiguration:
    taskmanager.numberOfTaskSlots: "2"
    execution.checkpointing.interval: "10s"
    state.checkpoints.dir: file:///opt/flink/paimon-warehouse/_checkpoints
  podTemplate:
    spec:
      initContainers:
        - name: init-paimon-dir
          image: paimon-hello-world:1.0
          imagePullPolicy: IfNotPresent
          command:
            - sh
            - -c
            - mkdir -p /opt/flink/paimon-warehouse/_checkpoints && chown 9999:9999 /opt/flink/paimon-warehouse /opt/flink/paimon-warehouse/_checkpoints && chmod 775 /opt/flink/paimon-warehouse /opt/flink/paimon-warehouse/_checkpoints
          securityContext:
            runAsUser: 0
          volumeMounts:
            - name: paimon-warehouse
              mountPath: /opt/flink/paimon-warehouse
      containers:
        - name: flink-main-container
          volumeMounts:
            - name: paimon-warehouse
              mountPath: /opt/flink/paimon-warehouse
      volumes:
        - name: paimon-warehouse
          persistentVolumeClaim:
            claimName: paimon-warehouse-pvc
  jobManager:
    replicas: 1
    resource:
      memory: "1536m"
      cpu: 1
  taskManager:
    resource:
      memory: "1536m"
      cpu: 1
  job:
    jarURI: local:///opt/flink/usrlib/paimon-hello-world.jar
    entryClass: example.paimon.PaimonHelloWorldJob
    args:
      - "file:///opt/flink/paimon-warehouse"
    parallelism: 2
    upgradeMode: stateless
```

> **Gotcha #2 — PVC permissions on Minikube:** `k8s.io/minikube-hostpath` provisions new PVC directories owned by `root:root`, while the official Flink image runs as non-root user `flink` (`uid 9999`). The `init-paimon-dir` initContainer runs non-recursive `chown 9999:9999` on the mount root and `_checkpoints` directory (non-recursive avoids racing with files already being written by another pod).

> **Gotcha #3 — Image pull policy & string configs:** Always quote values inside `flinkConfiguration` (e.g. `"2"`), load your local image into Minikube, and set `imagePullPolicy: IfNotPresent` so Kubernetes doesn't try to pull `paimon-hello-world:1.0` from Docker Hub.

Load the image into Minikube and apply the manifest:

```bash
minikube image load paimon-hello-world:1.0
kubectl apply -f paimon-deployment.yaml
```

---

## Step 5: Verify the Deployment, Checkpoints, and Paimon Files

Check that the `FlinkDeployment` reaches `RUNNING` / `STABLE` and both JobManager and TaskManager pods are ready:

```bash
kubectl get flinkdeployment paimon-hello-world
kubectl get pods -l app=paimon-hello-world
```

Expected output:

```text
NAME                 JOB STATUS   LIFECYCLE STATE
paimon-hello-world   RUNNING      STABLE

NAME                                  READY   STATUS    RESTARTS   AGE
paimon-hello-world-7d95c7f8d9-rfdlm   1/1     Running   0          42s
paimon-hello-world-taskmanager-1-1    1/1     Running   0          25s
```

Inspect the actual Apache Paimon directory layout written to the shared PVC:

```bash
kubectl exec deploy/paimon-hello-world -c flink-main-container -- \
  find /opt/flink/paimon-warehouse -maxdepth 5 -not -path '*/_checkpoints*'
```

You should see Paimon's bucketed Parquet files, schema, manifests, and atomic snapshots advancing every 10 seconds:

```text
/opt/flink/paimon-warehouse/hello_db.db/greetings/bucket-0/data-c071ac0c-...-0.parquet
/opt/flink/paimon-warehouse/hello_db.db/greetings/bucket-1/data-1b6ed51f-...-0.parquet
/opt/flink/paimon-warehouse/hello_db.db/greetings/schema/schema-0
/opt/flink/paimon-warehouse/hello_db.db/greetings/manifest/manifest-21eaeb44-...-0
/opt/flink/paimon-warehouse/hello_db.db/greetings/manifest/manifest-list-1f9f3506-...-1
/opt/flink/paimon-warehouse/hello_db.db/greetings/snapshot/EARLIEST
/opt/flink/paimon-warehouse/hello_db.db/greetings/snapshot/LATEST
/opt/flink/paimon-warehouse/hello_db.db/greetings/snapshot/snapshot-1
```

Each `snapshot-N` JSON records the schema version, manifest pointers, `commitKind` (`APPEND` / `COMPACT`), and record counts:

```json
{
  "version": 3,
  "id": 1,
  "schemaId": 0,
  "writerVersion": "java-2.1.1-...",
  "commitKind": "APPEND",
  "totalRecordCount": 5,
  "deltaRecordCount": 5
}
```

---

## Step 6: Query the Live Paimon Table with SQL

### Gotchas When Running Flink SQL Client Against a Live Cluster
1. **Port `6124` conflict:** Running `sql-client.sh` directly inside the JobManager pod loads `/opt/flink/conf/config.yaml`, which tries to bind BLOB Server port `6124` (already in use by the running JobManager).
2. **Memory cgroup limit:** Spawning a second JVM inside the JobManager's `1536m` container risks OOM/GC thrashing.

**Solution:** Run a temporary pod mounting the same `paimon-warehouse-pvc`, pass a minimal `config.yaml` with ephemeral ports (`0`), and cap the JVM heap (`JVM_ARGS="-Xmx512m"`):

```bash
kubectl run paimon-sql --rm -it --restart=Never \
  --image=paimon-hello-world:1.0 \
  --image-pull-policy=IfNotPresent \
  --overrides='{
    "spec": {
      "containers": [{
        "name": "paimon-sql",
        "image": "paimon-hello-world:1.0",
        "imagePullPolicy": "IfNotPresent",
        "stdin": true,
        "tty": true,
        "env": [{"name": "JVM_ARGS", "value": "-Xmx512m"}],
        "command": ["sh", "-c", "mkdir -p /tmp/sql-conf && printf \"blob.server.port: 0\nrest.port: 0\ntaskmanager.memory.managed.size: 64m\n\" > /tmp/sql-conf/config.yaml && FLINK_CONF_DIR=/tmp/sql-conf /opt/flink/bin/sql-client.sh"],
        "volumeMounts": [{"name": "paimon-warehouse", "mountPath": "/opt/flink/paimon-warehouse"}]
      }],
      "volumes": [{"name": "paimon-warehouse", "persistentVolumeClaim": {"claimName": "paimon-warehouse-pvc"}}]
    }
  }'
```

Inside `Flink SQL>`, run:

```sql
SET 'execution.target' = 'local';
SET 'execution.runtime-mode' = 'batch';
SET 'sql-client.execution.result-mode' = 'tableau';

CREATE CATALOG paimon_cat WITH (
  'type' = 'paimon',
  'warehouse' = 'file:///opt/flink/paimon-warehouse'
);
USE CATALOG paimon_cat;
USE hello_db;

-- Query the live merged primary-key table
SELECT greeting_id, message, event_count, last_seen
FROM greetings
ORDER BY greeting_id;

-- Inspect Paimon snapshot history
SELECT snapshot_id, commit_kind, total_record_count, delta_record_count
FROM greetings$snapshots
ORDER BY snapshot_id;

-- Time travel back to Snapshot 1
SELECT greeting_id, message, event_count
FROM greetings /*+ OPTIONS('scan.snapshot-id'='1') */
ORDER BY greeting_id;
```

Example live output from the running Minikube PVC:

```text
+-------------+--------------------------------+-------------+-------------------------+
| greeting_id |                        message | event_count |               last_seen |
+-------------+--------------------------------+-------------+-------------------------+
|           1 |          Hello, Apache Paimon! |         204 | 2026-12-12 04:09:35.782 |
|           2 | Streaming Lakehouse on Flin... |         222 | 2026-12-12 04:09:35.782 |
|           3 |   ACID Upserts on Minikube PVC |         181 | 2026-12-12 04:09:35.782 |
|           4 |  Snapshots & Time Travel Ready |         245 | 2026-12-12 04:09:34.874 |
|           5 |  Powered by Flink K8s Operator |         216 | 2026-12-12 04:09:35.782 |
+-------------+--------------------------------+-------------+-------------------------+
5 rows in set (3.75 seconds)
```

### Other SQL Tools for Querying Paimon

| Tool / Engine | Best For | Notes |
| :--- | :--- | :--- |
| **Flink SQL Client / Gateway** | Full Paimon support (streaming, primary-key merges, system tables, time travel) | Already bundled; pair SQL Gateway with DBeaver/DataGrip for a GUI |
| **DuckDB (`paimon` community ext.)** | Lightweight local exploration without a JVM | `INSTALL paimon FROM community; LOAD paimon; ATTACH '...' (TYPE paimon);` |
| **PyPaimon (`pypaimon[sql]`)** | Local Python/Arrow/Pandas SQL analytics | Powered by Rust + Apache DataFusion |
| **Trino** | Distributed ad-hoc SQL & BI tools | Native Paimon connector + JDBC/CLI |
| **StarRocks / Apache Doris** | Sub-second OLAP dashboards | `CREATE EXTERNAL CATALOG` directly over Paimon |
| **Apache Spark SQL** | Large-scale batch ETL & notebooks | `spark-sql` with `paimon-spark` JAR |

---

## Step 7: Monitor with the Flink Web UI and `k9s`

### Viewing the Flink Web UI

The Flink Kubernetes Operator exposes the JobManager REST/UI endpoint via a ClusterIP service named `<deployment-name>-rest` on port `8081`:

```bash
kubectl get svc -l app=paimon-hello-world
kubectl port-forward svc/paimon-hello-world-rest 8081:8081
```

Open **http://localhost:8081** to inspect:
- **Running Jobs & Job Graph:** `Source -> GroupAggregate -> Writer : greetings -> Global Committer : greetings`
- **Checkpoints tab:** Every 10-second checkpoint duration, size, and status (each completed checkpoint commits a Paimon snapshot)
- **TaskManagers / JobManager:** Memory/heap usage, slots, stdout, and logs

### Viewing Pods and CRDs with `k9s`

Run `k9s` in your terminal for a lightweight real-time view of the whole cluster with zero extra cluster overhead:

```bash
k9s
```

Handy `k9s` shortcuts:
- `:pods`, `:svc`, `:pvc`, `:flinkdeployments` — switch views (including Flink CRDs)
- `l` — stream container logs
- `d` — describe resource / check events
- `y` — inspect YAML
- `Shift+f` — start a port-forward directly on `paimon-hello-world-rest` (`8081:8081`)

*(If you prefer a browser or desktop GUI, `minikube dashboard`, **Headlamp**, or **Freelens** also connect straight to your `~/.kube/config`.)*

---

## Step 8: Cleanup

When you're finished experimenting, remove the `FlinkDeployment` and PVC to free memory and disk space on Minikube:

```bash
kubectl delete -f /home/yash/Learn/Kubernetes/paimon-hello-world/paimon-deployment.yaml
```

And if you want to shut down Minikube completely:

```bash
minikube stop
```

> **Resource Note:** If your Minikube cluster also runs heavy observability stacks (Prometheus, Grafana, Strimzi Kafka, Kubernetes Dashboard) on a 16 GB host, keep an eye on `free -h` before launching additional JVM query pods alongside Flink.
