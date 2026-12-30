# The Linux client check in a clean machine: a virtual display, the package tools and the libraries
# of Electron on top of the test image. Built by `npm run quality -- client --container`.
FROM eeg-quality-ci

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        dpkg fakeroot binutils xvfb xauth xdg-utils fonts-dejavu-core \
        libgtk-3-0 libnotify4 libnss3 libxss1 libxtst6 libatspi2.0-0 libuuid1 libsecret-1-0 \
        libgbm1 libasound2 libdrm2

# The current checks, also when the test image was built before their last change.
COPY quality quality

ENTRYPOINT ["xvfb-run", "--auto-servernum", "--server-args=-screen 0 1600x900x24", "node", "quality/cli.mjs"]
