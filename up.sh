#!/usr/bin/env bash
# Starts the shop on a Kubernetes cluster on this computer. Costs nothing.
#   bash up.sh         start, or bring up your latest changes
#   bash up.sh down    remove everything again
set -euo pipefail
cd "$(dirname "$0")"

for tool in docker kind kubectl helm; do
  command -v "$tool" >/dev/null || { echo "Please install $tool first, or use a Codespace, where everything is ready."; exit 1; }
done
if [[ ${1:-} == down ]]; then kind delete cluster --name break-it; exit; fi

exists() { kind get clusters 2>/dev/null | grep -qx break-it; }
answers() { kubectl --context kind-break-it --request-timeout 5s get --raw /readyz >/dev/null 2>&1; }

# After a restart of the computer the cluster may be asleep. Wake it, or make a new one.
if exists && ! answers; then
  echo "Waking the cluster."
  kind get nodes --name break-it | xargs docker start >/dev/null || true
  for _ in $(seq 20); do answers && break; sleep 3; done
  answers || kind delete cluster --name break-it
fi
exists || kind create cluster --config kind.yaml --wait 90s
kubectl config use-context kind-break-it >/dev/null

# A new name for every version of the code, so that Kubernetes sees the difference.
tag=$(cat Dockerfile requirements.txt $(find shop control -type f -not -name '*.pyc' | sort) | sha256sum | cut -c1-12)
[[ -n ${SKIP_BUILD:-} ]] || docker build --quiet --tag "break-it:$tag" . >/dev/null
docker image inspect "break-it:$tag" >/dev/null 2>&1 || docker tag break-it:latest "break-it:$tag"
kind load docker-image "break-it:$tag" --name break-it

# The part that measures how busy each copy is. The autoscaler needs it.
if ! kubectl -n kube-system get deployment metrics-server >/dev/null 2>&1; then
  kubectl apply -f https://github.com/kubernetes-sigs/metrics-server/releases/download/v0.8.0/components.yaml >/dev/null
  kubectl -n kube-system patch deployment metrics-server --type json --patch '[
    {"op": "add", "path": "/spec/template/spec/containers/0/args/-", "value": "--kubelet-insecure-tls"},
    {"op": "replace", "path": "/spec/template/spec/containers/0/args/3", "value": "--metric-resolution=10s"}]' >/dev/null
fi

helm upgrade --install break-it chart --namespace shop --create-namespace --set image="break-it:$tag" --wait --timeout 5m >/dev/null
echo "The shop is open."
echo "  Control room  http://localhost:8000"
echo "  Shop          http://localhost:8080"
