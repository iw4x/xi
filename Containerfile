# Xi's development image.
#
# The idea here is that all the development that requires Node can be done
# from the container, with the host only providing the container runtime.
# We keep the checkout on the host and mount it into the container so that
# one can continue to use whatever editor, etc., one normally uses without
# having to arrange for any of that inside the image.
#
# To build the image:
#
#   podman build -t localhost/xi-review .
#
# And then, from the root of the checkout, to install the dependencies:
#
#   podman run --rm --userns=keep-id:uid=1000,gid=1000 \
#     -v "$PWD:/project:Z" localhost/xi-review npm ci
#
# And to run the checks:
#
#   podman run --rm --userns=keep-id:uid=1000,gid=1000 \
#     -v "$PWD:/project:Z" localhost/xi-review npm run check
#
# Note that the dependencies installed by npm end up in the checkout on
# the host and are thus available to subsequent invocations of the
# container. In particular, we can remove the container after each
# invocation without having to install the dependencies anew.
#
# There is a somewhat subtle consequence of this arrangement: rebuilding
# the image with a newer version of Node leaves us with node_modules as
# populated by the old version. And some of what npm installs there is
# specific to the environment in which it ran (Electron's executable,
# native Node modules, etc.).
#
# So if we change the version of Node below or move the checkout to a
# machine of another architecture, we should run npm ci again. The same
# applies if we update package-lock.json. Note that npm ci takes care of
# removing the existing node_modules directory before installing from
# the lock file.
#
# The image runs as the node user whose uid/gid in the base image are
# both 1000. With rootless podman we arrange for these to correspond to
# the invoking user's uid/gid on the host (see --userns above). This way
# whatever files we create in the checkout from inside the container
# belong to the user working on the checkout, irrespective of what their
# actual uid/gid on the host happen to be.
#
# Note that an ordinary rebuild of the image will most likely reuse the
# layer in which we install the Debian packages. So if the purpose of
# rebuilding is to pick up Debian updates, pass --no-cache to podman
# build. For updates to the base image itself, see below.
#

# We pin the base image by the digest of its multi-platform image index.
# This way rebuilding the image on a machine of the same architecture
# starts with the same base image until we explicitly update it here.
#
# Note that the digest identifies the index from which the container
# runtime selects an image suitable for the machine on which we build.
# So, for example, on an aarch64 machine we still get the aarch64 version
# of the base image.
#
# We keep the tag here so that one can tell which version of Node and
# which Debian release we are using without having to look up the digest.
# When changing the tag, obtain the corresponding digest with:
#
#   skopeo inspect --format '{{.Digest}}' \
#     docker://docker.io/library/node:<tag>
#
# The situation with the Debian packages that we install ourselves is
# somewhat different in that we install whatever versions are available
# from the repositories at the time of the build. Pinning individual
# package versions would only work for as long as those versions remain
# available from the repositories.
#
# If we wanted to be able to rebuild the image with exactly the same
# versions of these packages at some later date, we would probably have
# to arrange for APT to use a dated snapshot from snapshot.debian.org.
#
# @@ For a development image this seems like more trouble than it is
#    worth at the moment. Revisit if we find ourselves having to reproduce
#    problems that turn out to depend on the Debian package versions.
#
FROM docker.io/library/node:26.14.0-trixie-slim@sha256:0266f6c9d930c7e62881a56f737231ea23fc02b0e96703da0784a09032f71389

LABEL org.opencontainers.image.title="xi-review" \
      org.opencontainers.image.description="Xi's development image"

RUN <<EOF
set -eu

# Note that apt-get update may exit with a zero status without having
# fetched all the package indexes (if one of the mirrors is temporarily
# inaccessible, for example). Normally APT will issue a warning and
# proceed with whatever indexes it managed to fetch or already had.
#
# In our case there is little sense in proceeding with the installation
# if we couldn't obtain the complete set of indexes. So arrange for APT
# to treat such a failure as an error, at which point we bail out of the
# build (see set -e above).
#
apt-get update -o APT::Update::Error-Mode=any

# The version of the Node image that we use is based on a fairly minimal
# Debian installation. This is sufficient for most of what we do here
# until we actually try to run Xi, at which point Electron expects to
# find a fair amount of what would normally be present on a desktop
# installation of Debian.
#
# The set of packages below was arrived at by looking at the shared
# libraries that ldd was unable to resolve in the Electron executable.
# Note that we only need to name enough packages for APT to bring in
# the rest via their dependencies. In particular, there are considerably
# more libraries involved than there are packages listed here.
#
# We install these without the recommended packages since we don't
# really need the rest of a desktop installation to run Electron.
#
# @@ Note that getting ldd to resolve all the libraries only gets us as
#    far as knowing that the dynamic linker should be able to load the
#    executable. There may still be things that Electron expects from
#    its environment once it starts running.
#
#    We've verified by hand that Electron 45.7.0 can create a window
#    under xvfb-run in this image with its sandbox enabled. It would
#    be good to have the end-to-end tests exercise this once we have
#    them, especially since we are likely to update Electron more
#    frequently than we revisit the list of packages below.
#
apt-get install -y --no-install-recommends \
  libasound2t64 \
  libatk-bridge2.0-0t64 \
  libcups2t64 \
  libgbm1 \
  libgtk-3-0t64 \
  libnss3

# For the end-to-end tests we will need to actually run Electron and
# have it create windows. We would like this to work on a machine that
# doesn't have a graphical session (a CI worker, for example), so we
# arrange for the tests to run under xvfb-run, which starts an X server
# backed by a virtual framebuffer for the duration of the invocation.
#
# Note that xvfb-run uses xauth to set up authentication for the X
# server it starts. The xvfb package only recommends xauth and normally
# APT would install it for us. Since we suppress the installation of
# recommended packages, we have to explicitly ask for it here.
#
apt-get install -y --no-install-recommends \
  xauth \
  xvfb

# For packaging Xi we use vpk, which is a .NET tool (see below).
# By default the .NET runtime expects to find ICU on the system.
# We could run it in the globalization-invariant mode but seeing
# that vpk deals with file names that may contain non-ASCII
# characters, it seems prudent to have the normal globalization
# support available.
#
# Note that vpk relies on the system's mksquashfs to create the
# filesystem that goes into the AppImage.
#
# We will also need curl to fetch the .NET SDK distribution from
# Microsoft. Neither curl nor the CA certificates it needs to
# verify the server's certificate are guaranteed to be present
# in the base image.
#
apt-get install -y --no-install-recommends \
  ca-certificates \
  curl \
  libicu76 \
  squashfs-tools \
  zstd

# We no longer need the package indexes once we have installed the
# packages. Note that we remove them as part of the same RUN instruction
# that fetched them so that they never make it into an image layer.
# Removing them in a subsequent RUN instruction would still leave the
# corresponding data in the earlier layer.
#
rm -rf /var/lib/apt/lists/*
EOF

# There is little the user can do about a newer version of npm being
# available since the version of npm we use is determined by the base
# image. So suppress the check that npm performs periodically and the
# resulting notice that otherwise ends up in the output of our commands.
#
ENV NPM_CONFIG_UPDATE_NOTIFIER=false

# Install the .NET SDK for use by vpk. Note that we don't need .NET
# to build or run Xi itself.
#
# We use Microsoft's binary distribution of the SDK since it is not
# available from Debian. As for which version to use, vpk 1.2.161
# supports .NET 8 through 10 and for now we use 10 (LTS).
#
ENV DOTNET_ROOT=/opt/dotnet \
    DOTNET_CLI_TELEMETRY_OPTOUT=1 \
    DOTNET_NOLOGO=1 \
    PATH=/opt/dotnet:/opt/vpk:$PATH

RUN <<EOF
set -eu

# The SHA-512 checksum is as published by Microsoft in the .NET 10
# release metadata (for the linux-x64 SDK archive corresponding to
# the below version).
#
v=10.0.405
sha=04194d97c08e371b9a91fa0617ad23dc6b228d3f7c776201c01af1433d569f95f3f30c88c6617c3bbc70f54eb8b4c4333a8b02bdb3ec80fb684dce54e2a37da5

# Note that we need the archive in its entirety before we can verify
# its checksum. So download it to a temporary file and only unpack it
# once we know we got what we expected.
#
curl -fsSL -o /tmp/dotnet.tar.gz \
  "https://builds.dotnet.microsoft.com/dotnet/Sdk/$v/dotnet-sdk-$v-linux-x64.tar.gz"
echo "$sha  /tmp/dotnet.tar.gz" | sha512sum -c -

# The archive is relative to the SDK installation directory (that is,
# there is no enclosing dotnet-sdk-$v directory).
#
mkdir /opt/dotnet
tar -xzf /tmp/dotnet.tar.gz -C /opt/dotnet
rm /tmp/dotnet.tar.gz

# Normally we would install vpk as a global .NET tool except that
# global in this context means per-user. And the user that will be
# running vpk is different from the one installing it here. So install
# it into a directory that we can put on PATH for both.
#
# Note that the version of vpk we use here should agree with that of
# the velopack package in package.json. We have code in Xi that relies
# on the behavior of this particular version of Velopack and when
# changing one we will presumably need to change the other.
#
# @@ Should we check this somewhere in the packaging code? It seems
#    quite easy to update the npm package without realizing there is
#    another version of Velopack specified here.
#
dotnet tool install --tool-path /opt/vpk vpk --version 1.2.161

# We should have everything vpk needs under /opt/vpk at this point
# (modulo .NET itself, of course). In particular, we have no further
# use for the NuGet package cache in root's home directory.
#
rm -rf /root/.nuget
EOF

# From this point on we have no reason to run anything as root. In
# particular, npm will install the dependencies into the mounted
# checkout and we want the resulting files to be owned by the user
# working on the checkout (see the uid/gid mapping discussion above).
#
USER node

# We use /project as the location of the checkout inside the container.
# There is actually a reason we don't call it /xi, which has to do with
# the way @electron/packager (20.3.1) obtains paths relative to the
# project directory in userPathFilter().
#
# It splits the absolute path of a file using the path to the project
# directory as the separator and takes the second element of the
# resulting array to be the relative path. This appears to work for as
# long as the separator doesn't occur again somewhere in the path.
#
# In our case, if the checkout is mounted at /xi, then for a file such
# as /xi/xi/main.ts we end up with:
#
#   ["", "", "/main.ts"]
#
# That is, as far as userPathFilter() is concerned, the relative path
# of this file is the empty string. Forge's webpack plugin takes this
# to mean that we are examining the project directory itself and lets
# it through. As a result, some of the sources that would normally be
# filtered out end up in the packaged application.
#
# For now we use a directory name that doesn't occur in the paths of
# the files we package, which sidesteps the problem.
#
# @@ Revisit once packager fixes the relative path calculation upstream.
#
WORKDIR /project
