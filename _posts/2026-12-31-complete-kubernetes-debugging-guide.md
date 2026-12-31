---
layout: post
title: "The Complete Kubernetes Debugging Guide: Pods, Services, Networking, Storage, and RBAC"
date: 2026-12-31 12:05:00 +0000
categories: [kubernetes, debugging, devops]
series: kubernetes-debugging
series_day: 1
description: "Stop guessing. Debug any cluster with this exact workflow - pods, deployments, services, ingress, ConfigMaps, storage, RBAC, nodes, and kubectl debug."
---

# The Complete Kubernetes Debugging Guide: Pods, Services, Networking, Storage, and RBAC

{% include series-nav.html %}

Most Kubernetes incidents I have seen were not hard because Kubernetes is mysterious. They were hard because somebody started in the middle. They stared at an Ingress while the pod was crash looping. They rewrote a Service selector while the real problem was a readiness probe pointing at the wrong port.

Kubernetes is a stack of small contracts. A Deployment promises a number of pods. A pod promises containers that start and stay ready. A Service promises a stable name for pods matching a label selector. An Ingress promises routing to a Service. Config, storage, RBAC, and nodes sit underneath. When something breaks, find which contract broke first instead of changing five things and hoping.

This is the workflow I use, in order. I will use namespace `prod` and a Deployment and Service called `api`. Replace those with yours, and first confirm where you are pointed:

```bash
kubectl config current-context
kubectl cluster-info
kubectl get ns
```

## 1. Golden K8s Workflow

Here is the whole guide in one line: pod, then Service, then Ingress, then config, then storage, then node, with events checked early and often. The order matters because each layer depends on the one before it. There is no point debugging Ingress routing to a Service with no healthy pods behind it.

Start broad, then narrow:

```bash
kubectl get pods -n prod -o wide
kubectl get deploy,rs,svc,ingress -n prod
kubectl get events -n prod --sort-by=.lastTimestamp
```

`-o wide` adds node name and pod IP, which you want the moment the problem smells like networking or a bad node. The second command shows the shape of the workload: replicas wanted, ReplicaSet state, Service ports, Ingress host. The third is the cluster narrating its own failures. Read recent events first and look for repeated warnings: failed scheduling, failed pulls, failed probes, failed mounts.

Then walk the chain:

1. **Pod:** Running and Ready? `1/1` in READY matters more than `Running`. A Running pod that is not Ready gets no Service traffic, by design.
2. **Service:** Does it have endpoints, the actual ready pod IPs behind it? No endpoints means nothing downstream can work.
3. **Ingress:** Does host and path route to the right Service and port? Check controller logs, not just the object.
4. **Config:** Does the pod see the ConfigMap, Secret, and env vars you think it sees? Old pods do not pick up new config by magic.
5. **Storage:** Is the PVC Bound, mounted, and writable by the container user?
6. **Node:** Ready, under pressure, tainted, or out of allocatable CPU and memory?
7. **Events:** What changed, and when? Events connect symptoms to a deploy, node event, or quota limit.


## 2. Pod Debugging

Pods are where most incidents live, so read a pod status like a diagnosis, not a label.

```bash
kubectl get pods -n prod
kubectl describe pod api-7d9c8f6b5-x2k4p -n prod
kubectl logs api-7d9c8f6b5-x2k4p -n prod --tail=200
```

`kubectl describe pod` is the most valuable command in this guide. Read it bottom up: Events at the end usually name the failure, and above them you get container state, last termination reason, exit code, restart count, requests and limits, mounts, and node. I describe before I theorize, every time.

### Pending

Pending means the pod was accepted but has not started, usually because it was not scheduled, or a volume blocks startup. The events say which:

```bash
kubectl describe pod api-7d9c8f6b5-x2k4p -n prod | tail -30
kubectl get pods -n prod --field-selector=status.phase=Pending
```

Common causes: insufficient CPU or memory for the pod requests on every node, a node selector or affinity rule matching no node, taints the pod does not tolerate, a PVC that is not Bound, or an exhausted namespace quota. The scheduler event is normally explicit, for example `0/5 nodes are available: 5 Insufficient memory`. Believe it, then compare requests with reality:

```bash
kubectl describe node <node-name> | grep -A 8 "Allocated resources"
kubectl top nodes
kubectl get resourcequota -n prod
```


### ImagePullBackOff and ErrImagePull

The kubelet cannot pull the image. Describe the pod and read the exact error: not found, unauthorized, and registry timeout are three different problems.

```bash
kubectl describe pod api-7d9c8f6b5-x2k4p -n prod
kubectl get pod api-7d9c8f6b5-x2k4p -n prod -o jsonpath='{.spec.containers[*].image}'
echo
kubectl get secret -n prod
```

Check image name and tag character by character. A tag never pushed, a private registry with a missing or expired `imagePullSecrets` entry, and a typo in the repository path look identical in STATUS. Pull secrets must live in the same namespace as the pod; Secrets never cross namespace boundaries.

### CrashLoopBackOff

The container starts, exits, and Kubernetes restarts it with a growing delay. CrashLoopBackOff is not the root cause; it is Kubernetes being polite about a container that keeps dying. Your sources of truth are current and previous logs:

```bash
kubectl logs api-7d9c8f6b5-x2k4p -n prod --tail=200
kubectl logs api-7d9c8f6b5-x2k4p -n prod --previous --tail=200
kubectl describe pod api-7d9c8f6b5-x2k4p -n prod
```

`--previous` is the flag people forget, and it often holds the real stack trace because the current container is still starting. For multi-container pods add `-c <container-name>`, or `--all-containers` for everything. In describe output find `Last State: Terminated`, reason, and exit code. Exit 1 usually means the app errored. Exit 137 is SIGKILL, pointing at OOMKilled or a forced kill. Exit 143 is SIGTERM, often normal shutdown during a rollout or drain.

Typical causes: missing env var, config file not where the app expects it, unreachable database at startup, bad command or args, or a liveness probe killing the container before it finishes starting. That last one deserves respect: a liveness probe is a kill switch, not a health report. If the app needs 40 seconds to warm up and the probe fails it at 10, Kubernetes restarts it forever. Use a startup probe for slow starters and keep liveness forgiving.

### OOMKilled

The container exceeded its memory limit and the kernel killed the process. Confirm the `OOMKilled` reason in describe output, then compare usage with the limit:

```bash
kubectl top pod api-7d9c8f6b5-x2k4p -n prod --containers
kubectl get pod api-7d9c8f6b5-x2k4p -n prod -o jsonpath='{.spec.containers[*].resources}'
echo
```

Ask the honest question: leak, spike, or a limit set by guessing? Raising the limit without knowing just moves the kill to a bigger number. For JVM-style runtimes, size the heap relative to the container limit, not the node. Also separate OOMKilled, which is about the container limit, from node memory pressure and eviction, which is about the whole node. They feel similar and are fixed differently.

If the pod is running, get inside it:

```bash
kubectl exec -it api-7d9c8f6b5-x2k4p -n prod -- sh
kubectl exec api-7d9c8f6b5-x2k4p -n prod -- env | sort
```

Many production images have no shell. That is good security and annoying debugging, which is exactly what `kubectl debug` in section 9 solves.

## 3. Deployment, ReplicaSet, Rollouts

When a deploy goes wrong, step back from individual pods. A Deployment manages ReplicaSets, each ReplicaSet manages pods for one pod template version, and a rollout shifts replicas from old to new.

```bash
kubectl get deploy api -n prod
kubectl get rs -n prod -l app=api
kubectl rollout status deployment/api -n prod --timeout=120s
kubectl rollout history deployment/api -n prod
```

`rollout status` waits and reports completion instead of you eyeballing pod counts, so use it in scripts and incidents. If it stalls, new pods usually never become Ready, so the Deployment correctly refuses to kill old ones. That is the system protecting you. Do not fight it by deleting old pods.

Inspect a revision and roll back when the new version is bad:

```bash
kubectl rollout history deployment/api -n prod --revision=3
kubectl rollout undo deployment/api -n prod
kubectl rollout undo deployment/api -n prod --to-revision=2
kubectl rollout pause deployment/api -n prod
kubectl rollout resume deployment/api -n prod
kubectl rollout restart deployment/api -n prod
```

Undo is the fastest mitigation for a broken release because it restores a template already proven in the cluster. Roll back first, debug the bad revision second. One warning: undo restores the pod template, not your database schema or ConfigMap edits made outside the Deployment. Know what your release touched.

### The bad readiness probe

The most common stalled rollout is a readiness probe that can never pass. The container runs, logs look fine, the app may even answer requests, but READY stays `0/1`, so no traffic and no rollout progress.

```bash
kubectl describe pod api-7d9c8f6b5-x2k4p -n prod
kubectl get deploy api -n prod -o yaml | grep -A 12 readinessProbe
kubectl port-forward pod/api-7d9c8f6b5-x2k4p -n prod 8080:8080
curl -v http://localhost:8080/healthz
```

Probe failures appear as events like `Readiness probe failed: HTTP probe failed with statuscode: 404` or connection refused. Compare probe path, port, and scheme with what the app actually serves. A health endpoint moved from `/health` to `/healthz`, a probe aimed at the metrics port, or HTTPS against a plain HTTP listener will all stall a rollout while the app is healthy.

Keep the three probes straight:

- **Startup:** gives slow containers time before liveness begins. Use for warmup and cache loading.
- **Readiness:** controls traffic. Failing it removes the pod from endpoints without restarting it.
- **Liveness:** controls restarts. Keep it shallow and local. If liveness depends on a downstream database, a database outage can restart every pod you own.

Finally, confirm labels line up after refactors. Labels are the glue; when the glue is wrong, everything looks haunted:

```bash
kubectl get deploy api -n prod -o jsonpath='{.spec.selector.matchLabels}'
echo
kubectl get pods -n prod --show-labels
```


## 4. Service and Networking

Networking bugs feel supernatural because many layers produce the same symptom: timeouts. Work inside out: pod, endpoints, Service, DNS, NetworkPolicy, Ingress.

### Endpoints showing none

This is the highest-value check in Kubernetes networking:

```bash
kubectl get svc api -n prod
kubectl get endpoints api -n prod
kubectl get endpointslices -n prod -l kubernetes.io/service-name=api
kubectl describe svc api -n prod
```

If ENDPOINTS shows `<none>`, the Service has no ready pod IPs behind it and traffic has nowhere to go. Causes are almost always one of three: the selector does not match pod labels, pods exist but are not Ready, or pods are in a different namespace. A Service only selects pods in its own namespace.

```bash
kubectl get svc api -n prod -o jsonpath='{.spec.selector}'
echo
kubectl get pods -n prod -l app=api --show-labels
kubectl get svc api -n prod -o yaml
```

Then check ports. Service `port` is what clients connect to; `targetPort` is what the container listens on. If the container listens on 8080 and `targetPort` says 80, endpoints exist and connections still fail. Named target ports must match a named container port in the pod spec.

### Port-forward to cut the problem in half

Port-forwarding bypasses Ingress and the load balancer:

```bash
kubectl port-forward pod/api-7d9c8f6b5-x2k4p -n prod 8080:8080
curl -v http://localhost:8080/healthz
kubectl port-forward svc/api -n prod 8080:80
curl -v http://localhost:8080/healthz
```

If pod forward works but Service forward fails, the app is fine and Service wiring is wrong. If both work but external traffic fails, the problem is at or above Ingress. If neither works, go back to the pod. This tells you which team owns the bug before you read application code.

### DNS testing with busybox

A Service `api` in namespace `prod` resolves as `api.prod.svc.cluster.local`, and usually as `api` within the same namespace. Test from a throwaway pod so you see DNS as workloads see it:

```bash
kubectl run dns-test --image=busybox:1.36 --restart=Never --rm -it -n prod -- nslookup api
kubectl run dns-test --image=busybox:1.36 --restart=Never --rm -it -n prod -- nslookup api.prod.svc.cluster.local
kubectl run net-test --image=busybox:1.36 --restart=Never --rm -it -n prod -- wget -qO- http://api/healthz
```

Short name fails but fully qualified works? Check search domains in `/etc/resolv.conf`. Both fail? Check CoreDNS:

```bash
kubectl get pods -n kube-system -l k8s-app=kube-dns
kubectl logs -n kube-system -l k8s-app=kube-dns --tail=100
kubectl get svc -n kube-system kube-dns
```


### NetworkPolicy

Policies are allow-list firewall rules. Once any policy selects a pod for ingress, all ingress to that pod is denied except what policies explicitly allow. A policy meant to open one port can silently close everything else if it is the first selecting those pods.

```bash
kubectl get networkpolicy -n prod
kubectl describe networkpolicy <policy-name> -n prod
kubectl get ns prod --show-labels
```

Check client egress and server ingress, selectors, namespace selectors, and ports. A common bug is allowing a namespace by name when the policy selects by namespace labels the namespace does not carry. Also confirm your networking plugin actually enforces NetworkPolicy; some setups accept the objects and enforce nothing.

### Ingress

An Ingress object is only a request; the controller does the work, so debug both:

```bash
kubectl get ingress -n prod
kubectl describe ingress api -n prod
kubectl get ingressclass
kubectl logs -n ingress-nginx -l app.kubernetes.io/component=controller --tail=200
```

Adjust controller namespace and labels to your installation. In describe output confirm host, path, backend Service and port, and the Address field. No address often means the controller or cloud load balancer never provisioned. In controller logs, a 502 or 503 usually means no healthy upstream, which sends you back to endpoints. A 404 with no matching rule means host or path did not match. Also check `ingressClassName`: with multiple controllers, a missing or nonexistent class can leave the object looking valid while no controller picks it up.

## 5. ConfigMap, Secret, Env Vars

Config bugs have a special flavor: everything looks deployed and the app still behaves like yesterday. Usually Kubernetes delivered new config to the cluster, but not to the running process.

```bash
kubectl get configmap,secret -n prod
kubectl describe configmap app-config -n prod
kubectl get deploy api -n prod -o yaml | grep -B 2 -A 6 -E "configMap|secret|envFrom|valueFrom"
kubectl exec api-7d9c8f6b5-x2k4p -n prod -- env | sort
```

The `env` output inside the pod is ground truth. If the value there is old or missing, stop debugging the app and fix delivery.

### Secrets and base64

Secret values in YAML are base64 encoded, not encrypted by that encoding. Anyone who can read the Secret can decode it, which is why RBAC on Secrets matters. To inspect a value you are authorized to see:

```bash
kubectl get secret api-secrets -n prod -o jsonpath='{.data.password}' | base64 -d
echo
```

Mind where output lands: scrollback, CI logs, and screenshots are where secrets leak. Prefer checking a key exists and has plausible length over printing it, and never paste a decoded secret into a ticket or chat.

Check key names too. A `secretKeyRef` naming a missing key fails startup with `CreateContainerConfigError`, and describe names the key. Same for a missing required ConfigMap. That looks like a pod problem but is a config problem.

### Why ConfigMap changes do not restart pods

Everyone learns this once. Config consumed as env vars keeps old values until pods restart, because env vars are set at container start. Config mounted as a volume is updated by the kubelet after a delay, but the app must notice and reload, and many apps read config once at boot. So restart deliberately after changing config:

```bash
kubectl rollout restart deployment/api -n prod
kubectl rollout status deployment/api -n prod --timeout=120s
```

Teams automate this with a checksum annotation on the pod template, so a config change triggers a rollout through GitOps or Helm. Either way: changing config in the cluster is not changing config in the process.


## 6. Storage PVC/PV/StatefulSets

Storage failures present as pods that will not start, pods that cannot write, or data that vanishes. Separate those symptoms early.

```bash
kubectl get pvc -n prod
kubectl describe pvc data-api-0 -n prod
kubectl get pv
kubectl get storageclass
```

A PVC should be `Bound` to a PV. If `Pending`, read its events: no default StorageClass, unsatisfiable size or access mode, or `WaitForFirstConsumer` binding waiting for pod scheduling. That last one is normal for topology-aware storage and links PVC and pod placement: if the pod cannot schedule, the volume never provisions, and both look stuck for one reason.

### FailedMount and ReadWriteOnce

A pod stuck in ContainerCreating with `FailedMount` or `FailedAttachVolume` has a volume the kubelet cannot attach or mount on that node:

```bash
kubectl describe pod api-7d9c8f6b5-x2k4p -n prod | tail -40
kubectl get volumeattachment
```

Read the event literally; it usually names the provider error: volume in use elsewhere, not found, or storage API permission denied. Multi-attach is the classic block storage case. Most cloud block volumes are `ReadWriteOnce`: one node can mount read-write at a time, though multiple pods on that node can share. During rollouts and drains, a new pod on another node waits for a volume still attached to the old node. A Deployment with one RWO volume and a surging rolling update can deadlock itself; use `Recreate`, a StatefulSet, or shared storage with `ReadWriteMany` where supported. Know the modes: `ReadWriteOnce`, `ReadOnlyMany`, `ReadWriteMany`. Requesting a mode your provisioner cannot provide leaves the PVC Pending forever.

### AZ mismatch

Cloud volumes live in one availability zone, so the pod must schedule in that zone. A volume in zone A with capacity only in zone B leaves the pod Pending with a volume node affinity conflict:

```bash
kubectl get pv -o wide
kubectl get nodes -L topology.kubernetes.io/zone
kubectl describe pvc data-api-0 -n prod
```

`WaitForFirstConsumer` exists to prevent this by delaying provisioning until placement. Pre-provisioned or snapshot-restored volumes make placement your constraint, so plan capacity per zone, not just per cluster.

### Permissions and fsGroup

Pod starts, volume mounts, app gets permission denied writing to its data directory: usually a user ID mismatch. The container runs non-root, the volume root is owned by root, and nothing set group ownership. The fix is normally `fsGroup` in the pod security context, which sets group ownership on volume contents and adds that group to the process:

```bash
kubectl get pod api-7d9c8f6b5-x2k4p -n prod -o jsonpath='{.spec.securityContext}'
echo
kubectl exec api-7d9c8f6b5-x2k4p -n prod -- id
kubectl exec api-7d9c8f6b5-x2k4p -n prod -- ls -ld /data
```

Compare IDs, and check container-level `securityContext`, which overrides pod-level. Resist running as root to make the error disappear; that trades a clear permission bug for a quiet security regression.

### StatefulSets

StatefulSets add stable pod names, stable network identity via a headless Service, and a PVC per pod from `volumeClaimTemplates`:

```bash
kubectl get statefulset -n prod
kubectl get pods -n prod -l app=db
kubectl get pvc -n prod
```

Pods create and delete in order by default, so one stuck pod blocks later ones. Deleting or scaling down a StatefulSet does not delete PVCs, which protects data and accumulates orphaned volumes if unwatched. With stateful workloads, a fast wrong move can cost data while a slow correct move costs minutes. Choose minutes.

## 7. RBAC

RBAC errors are refreshingly honest: the API server tells you who you are, what you tried, and what was denied. Read the error as a precise statement about subject, verb, resource, and namespace.

Ask the API server directly:

```bash
kubectl auth can-i get pods -n prod
kubectl auth can-i create deployments -n prod
kubectl auth can-i --list -n prod
kubectl auth whoami
```

`can-i` answers for your identity; `--list` shows everything you can do in a namespace. To test a workload identity, impersonate its ServiceAccount, which requires impersonation permission admins have and most users should not:

```bash
kubectl auth can-i get secrets -n prod --as=system:serviceaccount:prod:api
kubectl auth can-i get pods -A --as=system:serviceaccount:prod:api
```

### Role versus ClusterRole

A Role grants inside one namespace. A ClusterRole grants cluster-wide, for cluster-scoped resources like nodes, or namespaced resources in every namespace when bound cluster-wide. A ClusterRole bound by a RoleBinding is limited to that namespace, a common pattern for standard team permissions. RoleBindings grant in their namespace; ClusterRoleBindings grant everywhere. List all the pieces:

```bash
kubectl get role,rolebinding -n prod
kubectl get clusterrole,clusterrolebinding | grep -i api
kubectl describe rolebinding <binding-name> -n prod
kubectl get serviceaccount -n prod
kubectl get pod api-7d9c8f6b5-x2k4p -n prod -o jsonpath='{.spec.serviceAccountName}'
echo
```

A Deployment missing `serviceAccountName` runs as `default`, which usually has no permissions. The forbidden errors then look like RBAC design and are really a missing line in the pod spec.



Check wrong namespace, wrong verb (controllers need `get`, `list`, `watch`), wrong API group (`deployments` is in `apps`), and subresources like `pods/log`. Treat pod creation like shell access: a pod can mount namespace Secrets and run arbitrary images.

## 8. Node, Scheduler, Cluster Health

Sometimes the workload is fine and the ground under it is not. Node problems show up as Pending pods, evictions, restarts with no app-level reason, or one node behaving differently from the rest.

```bash
kubectl get nodes -o wide
kubectl top nodes
kubectl describe node <node-name>
```

In describe output read Conditions first: healthy means `Ready` True and pressure conditions False. Then capacity versus allocatable, because allocatable is what the scheduler can hand out after reservations. Then allocated resources, because scheduling is based on requests. A node can look idle by actual usage and still refuse pods because requests promised its capacity away. That gap between requested and used is core cluster operations.

### DiskPressure and MemoryPressure

Past thresholds, the kubelet sets pressure conditions and evicts pods, starting with those exceeding requests and lower priority:

```bash
kubectl describe node <node-name> | grep -A 6 Conditions
kubectl get pods -A --field-selector=status.phase=Failed -o wide
kubectl get events -A --sort-by=.lastTimestamp | grep -i evict
```

DiskPressure is often image and log accumulation, or workloads writing through `emptyDir` or host paths. Find what consumes disk before deleting blindly, and set image garbage collection and log rotation deliberately. MemoryPressure means the node is close to truly running out; evicted pods show reason `Evicted`. Fixes are right-sizing requests, sensible limits, and capacity, in that order of honesty. Keep eviction distinct from OOMKilled: eviction is the kubelet protecting the node, OOMKilled is the kernel enforcing a container limit.

### Taints and tolerations

Taints repel pods unless tolerated. They reserve nodes for special workloads, and they also quietly stop a node accepting work when someone taints it for maintenance and forgets:

```bash
kubectl describe node <node-name> | grep -i taint
kubectl get nodes -o jsonpath='{range .items[*]}{.metadata.name}{"\t"}{.spec.taints}{"\n"}{end}'
kubectl taint nodes <node-name> maintenance=true:NoSchedule
kubectl taint nodes <node-name> maintenance:NoSchedule-
```

`NoSchedule` blocks new pods, `NoExecute` also evicts running pods that do not tolerate it, and `PreferNoSchedule` is a soft hint. The trailing minus removes a taint; practice that syntax before an incident. When scheduler events mention untolerated taints, compare taint keys with pod tolerations.

### Cordon and drain

Cordon marks a node unschedulable. Drain evicts pods gracefully to reschedule elsewhere. Together they are the correct way to empty a node:

```bash
kubectl cordon <node-name>
kubectl drain <node-name> --ignore-daemonsets --delete-emptydir-data
kubectl uncordon <node-name>
kubectl get pdb -n prod
```

`--ignore-daemonsets` is required because DaemonSet pods run on every node by design. `--delete-emptydir-data` acknowledges `emptyDir` data loss. Drain respects PodDisruptionBudgets, so a stalled drain is a PDB telling you eviction would break the availability you asked for. Read it and decide consciously instead of forcing.

When everything looks vaguely broken, check system pods and API health:

```bash
kubectl get pods -n kube-system
kubectl get --raw='/readyz?verbose'
```


## 9. Advanced Debugging

When logs, describe, and exec are not enough, Kubernetes has stronger tools. Use them deliberately; some grant serious access.

### kubectl debug and ephemeral containers

Ephemeral containers attach a debugging container to a running pod, sharing its namespaces, without restarting it or changing its spec. The feature is GA since Kubernetes 1.25, so current clusters can rely on it. It is the answer to distroless images with no shell:

```bash
kubectl debug -it api-7d9c8f6b5-x2k4p -n prod --image=busybox:1.36 --target=api -- sh
kubectl debug -it api-7d9c8f6b5-x2k4p -n prod --image=nicolaka/netshoot --target=api
```

`--target` shares the process namespace with the named container. Without it you still share the network namespace, enough for most connectivity checks. Ephemeral containers are not restarted on exit and cannot have ports or probes; they are debugging tools, not sidecars you forgot to declare.

Netshoot bundles `curl`, `dig`, `nslookup`, `ss`, `ip`, `ping`, `traceroute`, and `tcpdump`, run from the exact network position of the failing pod. That phrase is the point: testing from your laptop proves your laptop can reach something, not that the pod can.

### tcpdump inside a pod

To see whether packets arrive at all, capture them:

```bash
kubectl debug -it api-7d9c8f6b5-x2k4p -n prod --image=nicolaka/netshoot --target=api -- tcpdump -i any -nn port 8080
```

Generate traffic from another terminal. SYNs arriving with no reply points at the app or its listener. Nothing arriving points upstream: Service, endpoints, policy, routing. Repeated retransmissions suggest MTU or path problems over application logic. Packet capture ends arguments dashboards cannot. Filter tightly and capture briefly, since payloads can contain sensitive data.

You can also copy a pod to debug a crash too fast to inspect, overriding its command without touching the original:

```bash
kubectl debug api-7d9c8f6b5-x2k4p -n prod --copy-to=api-debug -it -- sh
kubectl delete pod api-debug -n prod
```

### Debugging a node

For node-level problems, `kubectl debug` starts a privileged pod on that node with the host filesystem mounted at `/host`:

```bash
kubectl debug node/<node-name> -it --image=busybox:1.36
```

Treat this as root access to the node, because it effectively is. Use it with permission, for a reason, and remove the pod after. On managed clusters this may be restricted, and replacing a sick node is often the right call anyway. Cattle, not pets, applies to nodes too.

### stern and k9s

`stern` tails logs from many pods at once, following rollouts as pods come and go:

```bash
stern api -n prod
stern api -n prod --since 10m
stern -n prod -l app=api --tail 50
```

Watching replicas interleaved shows patterns one pod hides. One replica erroring points at that pod or node; all erroring together points at a shared dependency or the new version.

`k9s` is a terminal UI that makes this whole workflow faster: pods, describe, logs, events, and usage a few keystrokes apart. Learn the `kubectl` commands first, because they work everywhere and belong in runbooks and incident channels. Then use k9s for speed. A tool should accelerate a workflow you understand, not replace understanding it.


## 10. Complete K8s Troubleshooting Checklist

Print this. Work top to bottom. Hunches are allowed after the checklist, not instead of it.

**Context and scope**

- [ ] Confirm context, cluster, namespace: `kubectl config current-context`
- [ ] Blast radius: one pod, Deployment, namespace, or cluster?
- [ ] What changed: deploy, config, node event, certificate, quota?

**Pods**

- [ ] `kubectl get pods -n prod -o wide`: STATUS, READY, RESTARTS, NODE.
- [ ] `kubectl describe pod <pod> -n prod`, Events bottom up.
- [ ] Pending: scheduler event. Requests, affinity, taints, PVC, quota.
- [ ] ImagePullBackOff: image, tag, registry, pull secret in same namespace.
- [ ] CrashLoopBackOff: `kubectl logs <pod> -n prod --previous` plus exit code.
- [ ] OOMKilled: `kubectl top pod --containers` versus memory limits.
- [ ] Running, not Ready: readiness probe path, port, scheme versus the app.

**Deployment and rollout**

- [ ] `kubectl rollout status deployment/api -n prod --timeout=120s`
- [ ] `kubectl rollout history deployment/api -n prod`; identify bad revision.
- [ ] Broken release: `kubectl rollout undo deployment/api -n prod` first.
- [ ] Check `maxUnavailable`, `maxSurge`, replicas, PodDisruptionBudgets.

**Service and networking**

- [ ] `kubectl get endpoints api -n prod`; treat `<none>` as the primary bug.
- [ ] Selector versus pod labels; `targetPort` versus container port.
- [ ] Port-forward pod, then Service; curl both to split app from wiring.
- [ ] DNS from busybox: short name and fully qualified name.
- [ ] NetworkPolicy on client egress and server ingress, namespace labels included.
- [ ] Ingress host, path, backend, class, address, controller logs.

**Config and secrets**

- [ ] Compare object, pod spec reference, and `env` inside the pod.
- [ ] `CreateContainerConfigError` and missing keys in describe output.
- [ ] After config changes: `kubectl rollout restart deployment/api -n prod`.
- [ ] Env vars and `subPath` mounts never update in a running container.

**Storage**

- [ ] `kubectl get pvc -n prod` Bound, or read PVC events if Pending.
- [ ] FailedMount or multi-attach: access mode, especially ReadWriteOnce.
- [ ] Volume zone versus node zones for AZ mismatch.
- [ ] Permission denied: `id` in pod versus ownership and `fsGroup`.

**RBAC**

- [ ] `kubectl auth can-i <verb> <resource> -n prod`
- [ ] Workload identity: `--as=system:serviceaccount:prod:api`
- [ ] Pod ServiceAccount, Role, RoleBinding, namespace scope.
- [ ] Verb, API group, subresources like `pods/log` and `pods/exec`.

**Nodes and cluster**

- [ ] `kubectl get nodes -o wide` and `kubectl top nodes`.
- [ ] Conditions: DiskPressure, MemoryPressure, Ready.
- [ ] Requests versus allocatable, not just actual usage.
- [ ] Taints and tolerations when pods will not schedule.
- [ ] Cordon and drain respecting PodDisruptionBudgets.

**Advanced, when needed**

- [ ] `kubectl debug -it <pod> -n prod --image=nicolaka/netshoot --target=api`
- [ ] `tcpdump` in the pod network namespace to prove packet arrival.
- [ ] `kubectl debug node/<node-name>` only with permission; clean up after.
- [ ] `stern` for multi-pod logs, `k9s` for speed, written timeline throughout.

**Close the loop**

- [ ] Root cause in one sentence, naming the contract that broke.
- [ ] Confirm recovery from the user side, not just pod status.
- [ ] Remove debug pods, port-forwards, temporary changes.
- [ ] Add a guardrail: probe fix, alert, policy, runbook line, or test.

Happy debugging. May your endpoints never be `<none>`.
