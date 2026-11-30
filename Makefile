.PHONY: help setup start stop restart status logs auth-github webhook-github
RUN_NODE = sh scripts/with-node.sh
export REPO
ifneq ($(strip $(AI_PROVIDER)),)
export AI_PROVIDER
else
unexport AI_PROVIDER
endif

help:
	@printf '%s\n' 'make setup          Check requirements, connect GitHub and AI, build and start' \
		'make start          Start the dashboard and background worker' \
		'make stop           Stop the managed services' \
		'make restart        Restart the managed services' \
		'make status         Show service status and dashboard URL' \
		'make logs           Show recent service logs' \
		'make auth-github    Sign in to GitHub' \
		'make webhook-github REPO=owner/repository    Forward signed GitHub events for a repository'

setup:
	@$(RUN_NODE) scripts/setup.cjs

start stop restart status logs:
	@$(RUN_NODE) scripts/service.cjs $@

auth-github:
	@$(RUN_NODE) scripts/github-cli.cjs

webhook-github:
	@$(RUN_NODE) scripts/github-webhook.cjs
